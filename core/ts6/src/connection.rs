//! The live transport: one UDP socket, packet encoding (compression, split,
//! encryption), in-order reassembly, acknowledgements, resends and pings.
//!
//! This is the client side of the connection. Packets go out as C2S packets and
//! come in as S2C packets.

use std::collections::VecDeque;
use std::net::SocketAddr;
use std::ops::Add;
use std::time::Duration;

use tokio::net::UdpSocket;
use tokio::time::Instant;

use crate::crypto::{self, CachedKey, EccKeyPubP256};
use crate::error::{Error, Result};
use crate::packets::{
	self, AudioData, CodecType, Direction, Flags, InPacket, OutPacket, PacketType, S2CInitData,
};
use crate::{MAX_DECOMPRESSED_SIZE, MAX_FRAGMENTS_LENGTH, MAX_UDP_PACKET_LENGTH};

/// Out-of-order command packets older than this window are dropped.
const MAX_QUEUE_LEN: u16 = 200;
/// Wait this long for an ack before a command packet is sent again.
const RESEND_TIMEOUT: Duration = Duration::from_millis(600);
/// Give up after this many tries of the same packet.
const MAX_TRIES: u8 = 8;
/// Send a ping when nothing was sent for this long.
const PING_INTERVAL: Duration = Duration::from_millis(900);
/// Longest wait inside [`Connection::next`] before timers run again.
const TICK: Duration = Duration::from_millis(150);
/// Timeout while the handshake is running.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
/// Timeout after the connection is up.
const CONNECTED_TIMEOUT: Duration = Duration::from_secs(30);

/// A packet id plus the generation it belongs to (the id wraps at 65536).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub struct PartialPacketId {
	pub generation_id: u32,
	pub packet_id: u16,
}

impl PartialPacketId {
	pub fn next(self) -> Self {
		self + 1
	}
}

impl Add<u16> for PartialPacketId {
	type Output = Self;
	fn add(self, rhs: u16) -> Self::Output {
		let (packet_id, carry) = self.packet_id.overflowing_add(rhs);
		Self {
			generation_id: if carry { self.generation_id.wrapping_add(1) } else { self.generation_id },
			packet_id,
		}
	}
}

/// Everything needed once the handshake is done.
pub struct ConnectedParams {
	/// Our client id, given by the server in `initserver`.
	pub c_id: u16,
	/// Whether voice packets are encrypted.
	pub voice_encryption: bool,
	/// The server's long-term identity key.
	pub public_key: EccKeyPubP256,
	/// Key material shared by both sides for packet encryption.
	pub shared_iv: [u8; 64],
	/// MAC for unencrypted packets (Ping, Pong).
	pub shared_mac: [u8; 8],
	/// Cached key and nonce per packet type and direction.
	pub key_cache: [[CachedKey; 2]; 8],
}

impl ConnectedParams {
	pub fn new(public_key: EccKeyPubP256, shared_iv: [u8; 64], shared_mac: [u8; 8]) -> Self {
		Self {
			c_id: 0,
			voice_encryption: true,
			public_key,
			shared_iv,
			shared_mac,
			key_cache: crypto::new_key_cache(),
		}
	}
}

/// One item that came in from the server.
#[derive(Debug, Clone)]
pub enum Incoming {
	Init1 { random1: [u8; 16], random0_r: [u8; 4] },
	Init3 { x: [u8; 64], n: [u8; 64], level: u32, random2: [u8; 100] },
	Init127,
	/// A complete command (`name key=value ...`), decompressed and reassembled.
	Command(Vec<u8>),
	Audio { from: u16, codec: CodecType, id: u16, data: Vec<u8> },
	/// The server acknowledged our packets of `packet_type` up to `id`.
	Ack { packet_type: PacketType, id: u16 },
}

/// A sent packet that still waits for an ack.
struct Unacked {
	part: PartialPacketId,
	p_type: PacketType,
	data: Vec<u8>,
	last_sent: Instant,
	tries: u8,
}

#[derive(Default)]
struct Codec {
	outgoing_p_ids: [PartialPacketId; 9],
	incoming_p_ids: [PartialPacketId; 9],
	/// Out-of-order command packets, per Command and CommandLow.
	receive_queue: [Vec<Vec<u8>>; 2],
	/// Incomplete fragmented command, with the first packet's header.
	fragmented_queue: [Option<Vec<u8>>; 2],
}

/// A live UDP connection to one server.
pub struct Connection {
	socket: UdpSocket,
	remote: SocketAddr,
	params: Option<ConnectedParams>,
	codec: Codec,
	unacked: Vec<Unacked>,
	pending_events: VecDeque<Incoming>,
	last_receive: Instant,
	last_send: Instant,
	timeout: Duration,
	/// Protocol name used in errors and logs.
	pub label: String,
}

impl Connection {
	/// Creates a connection over an already bound UDP socket.
	pub fn new(socket: UdpSocket, remote: SocketAddr) -> Self {
		let mut codec = Codec::default();
		// The first command the client sends (clientek) has id 1. The command
		// inside Init4 (clientinitiv) is not counted.
		codec.outgoing_p_ids[PacketType::Command.index()] = PartialPacketId { generation_id: 0, packet_id: 1 };
		let now = Instant::now();
		Self {
			socket,
			remote,
			params: None,
			codec,
			unacked: Vec::new(),
			pending_events: VecDeque::new(),
			last_receive: now,
			last_send: now,
			timeout: CONNECT_TIMEOUT,
			label: String::new(),
		}
	}

	/// The address of the server.
	pub fn remote_addr(&self) -> SocketAddr {
		self.remote
	}

	/// Installs the handshake result. Called right after `initivexpand2` is verified.
	pub fn set_params(&mut self, params: ConnectedParams) {
		self.params = Some(params);
	}

	/// Sets our client id from `initserver`.
	pub fn set_client_id(&mut self, c_id: u16) {
		if let Some(params) = self.params.as_mut() {
			params.c_id = c_id;
		}
	}

	/// Switches the idle timeout to the connected value.
	pub fn set_connected(&mut self) {
		self.timeout = CONNECTED_TIMEOUT;
		self.last_receive = Instant::now();
	}

	pub fn client_id(&self) -> Option<u16> {
		self.params.as_ref().map(|p| p.c_id)
	}

	/// The next incoming item. Runs resends, pings and timeouts while it waits.
	pub async fn next(&mut self) -> Result<Incoming> {
		loop {
			if let Some(ev) = self.pending_events.pop_front() {
				return Ok(ev);
			}
			self.tick().await?;
			let mut buf = vec![0u8; MAX_UDP_PACKET_LENGTH + 100];
			match tokio::time::timeout(TICK, self.socket.recv_from(&mut buf)).await {
				Ok(Ok((n, addr))) => {
					if addr != self.remote {
						continue;
					}
					self.last_receive = Instant::now();
					buf.truncate(n);
					self.handle_datagram(buf).await?;
				}
				Ok(Err(e)) => return Err(Error::Network(e.to_string())),
				Err(_) => {}
			}
		}
	}

	async fn send_raw(&mut self, data: &[u8]) -> Result<()> {
		self.last_send = Instant::now();
		self.socket
			.send_to(data, self.remote)
			.await
			.map_err(|e| Error::Network(e.to_string()))?;
		Ok(())
	}

	/// Sends one packet. Command packets are kept until the server acks them.
	pub async fn send_packet(&mut self, packet: OutPacket) -> Result<PartialPacketId> {
		let p_type = packet.packet_type();
		let track = p_type.is_command();
		let encoded = self.encode(packet)?;
		let mut last = PartialPacketId::default();
		for (part, data) in encoded {
			if track {
				self.unacked.push(Unacked {
					part,
					p_type,
					data: data.clone(),
					last_sent: Instant::now(),
					tries: 1,
				});
			}
			self.send_raw(&data).await?;
			last = part;
		}
		Ok(last)
	}

	/// Sends a packet without tracking it (used for the handshake, which resends on its own).
	pub async fn send_untracked(&mut self, packet: OutPacket) -> Result<()> {
		let encoded = self.encode(packet)?;
		for (_, data) in encoded {
			self.send_raw(&data).await?;
		}
		Ok(())
	}

	/// Encodes a packet: ids, flags, encryption, compression and splitting.
	fn encode(&mut self, mut packet: OutPacket) -> Result<Vec<(PartialPacketId, Vec<u8>)>> {
		let p_type = packet.packet_type();
		if p_type.is_command() {
			packet.set_flags(packet.flags() | Flags::NEWPROTOCOL);
		}
		let type_i = p_type.index();
		let p_id = if p_type == PacketType::Init {
			PartialPacketId::default()
		} else {
			self.codec.outgoing_p_ids[type_i]
		};

		// The first command before encryption is in place uses the fixed key:
		// `clientek` (id 1 when we send it) and our first ack (id 0).
		let mut fake = p_type == PacketType::Command
			&& p_id.generation_id == 0
			&& p_id.packet_id == 1
			&& packet.content().starts_with(b"clientek");
		fake |= p_type == PacketType::Ack && p_id.generation_id == 0 && p_id.packet_id == 0;

		let (should_encrypt, c_id) = match self.params.as_ref() {
			Some(params) => (crypto::should_encrypt(p_type, params.voice_encryption), params.c_id),
			None => {
				// No shared key yet: everything that would be encrypted uses the fixed handshake key.
				let s = crypto::should_encrypt(p_type, false);
				if s {
					fake = true;
				}
				(s, 0)
			}
		};
		packet.set_client_id(c_id);

		if !should_encrypt && !fake {
			packet.set_flags(packet.flags() | Flags::UNENCRYPTED);
			if let Some(params) = self.params.as_ref() {
				packet.mac_mut().copy_from_slice(&params.shared_mac);
			}
		}

		let packets = if p_type.is_command() {
			packets::compress_and_split(true, packet)
		} else {
			if p_type.is_voice() {
				let id = self.codec.outgoing_p_ids[type_i].packet_id;
				let content = packet.content_mut();
				if content.len() >= 2 {
					content[..2].copy_from_slice(&id.to_be_bytes());
				}
			}
			vec![packet]
		};

		let mut out = Vec::with_capacity(packets.len());
		for mut packet in packets {
			let this_id = if p_type == PacketType::Init {
				PartialPacketId::default()
			} else {
				let id = self.codec.outgoing_p_ids[type_i];
				packet.set_packet_id(id.packet_id);
				id
			};
			if fake {
				crypto::encrypt_fake(&mut packet)?;
			} else if should_encrypt {
				let params = self.params.as_mut().expect("encryption needs connection params");
				crypto::encrypt(&mut packet, this_id.generation_id, &params.shared_iv, &mut params.key_cache)?;
			}
			if p_type != PacketType::Init {
				self.codec.outgoing_p_ids[type_i] = this_id.next();
			}
			out.push((this_id, packet.into_vec()));
		}
		Ok(out)
	}

	async fn tick(&mut self) -> Result<()> {
		let now = Instant::now();
		let mut resend: Vec<Vec<u8>> = Vec::new();
		for u in self.unacked.iter_mut() {
			if now.duration_since(u.last_sent) >= RESEND_TIMEOUT {
				if u.tries >= MAX_TRIES {
					return Err(Error::Timeout("no answer from the server"));
				}
				u.tries += 1;
				u.last_sent = now;
				resend.push(u.data.clone());
			}
		}
		for data in resend {
			self.send_raw(&data).await?;
		}
		if now.duration_since(self.last_send) >= PING_INTERVAL {
			let packet = OutPacket::new_with_dir(Direction::C2S, Flags::empty(), PacketType::Ping);
			let encoded = self.encode(packet)?;
			for (_, data) in encoded {
				self.send_raw(&data).await?;
			}
		}
		if now.duration_since(self.last_receive) >= self.timeout {
			return Err(Error::Timeout("connection timed out"));
		}
		Ok(())
	}

	/// Checks whether an incoming packet id is inside the receive window.
	fn in_receive_window(&self, p_type: PacketType, p_id: u16) -> (bool, u32, u16, u16) {
		if p_type == PacketType::Init {
			return (true, 0, 0, 0);
		}
		let type_i = p_type.index();
		let cur_next = self.codec.incoming_p_ids[type_i].packet_id;
		let (limit, next_gen) = cur_next.overflowing_add(u16::MAX / 2);
		let gen = self.codec.incoming_p_ids[type_i].generation_id;
		let in_win = (!next_gen && p_id >= cur_next && p_id < limit)
			|| (next_gen && (p_id >= cur_next || p_id < limit));
		let gen_id = if in_win {
			if next_gen && p_id < limit {
				gen + 1
			} else {
				gen
			}
		} else if p_id < cur_next {
			gen
		} else {
			gen.wrapping_sub(1)
		};
		(in_win, gen_id, cur_next, limit)
	}

	fn ack_unacked(&mut self, p_type: PacketType, ack_id: u16) {
		self.unacked
			.retain(|u| !(u.p_type == p_type && u.part.packet_id <= ack_id));
	}

	async fn send_ack(&mut self, for_type: PacketType, id: u16) -> Result<()> {
		if for_type != PacketType::Command && for_type != PacketType::CommandLow && for_type != PacketType::Ping {
			return Ok(());
		}
		let packet = packets::ack_packet(Direction::C2S, for_type, id);
		let encoded = self.encode(packet)?;
		for (_, data) in encoded {
			self.send_raw(&data).await?;
		}
		Ok(())
	}

	/// Processes one complete UDP datagram from the server.
	async fn handle_datagram(&mut self, mut packet_data: Vec<u8>) -> Result<()> {
		let dir = Direction::S2C;
		let mut packet = InPacket::try_new(dir, &packet_data)?;
		let p_type = packet.packet_type();
		let id = packet.packet_id();
		let (in_win, gen_id, _, _) = self.in_receive_window(p_type, id);

		if !(in_win || p_type.is_ack() || p_type.is_voice()) {
			// Duplicate or too old: answer again so the server can move on.
			if p_type.is_command() {
				self.send_ack(p_type, id).await?;
			}
			return Ok(());
		}

		if !packet.flags().contains(Flags::UNENCRYPTED) {
			// The first ack packet from the server (id 1) only confirms the
			// `clientinitiv`; `initserver` is taken as the ack for `clientek`.
			if p_type == PacketType::Ack && id == 1 {
				return Ok(());
			}
			let try_fake = (p_type == PacketType::Ack && id <= 1) || self.params.is_none();
			let mut plain = None;
			if try_fake {
				if let Ok(c) = crypto::decrypt_fake(&packet) {
					plain = Some(c);
				}
			}
			if plain.is_none() {
				if let Some(params) = self.params.as_mut() {
					plain = Some(crypto::decrypt(&packet, gen_id, &params.shared_iv, &mut params.key_cache)?);
				} else {
					return Err(Error::WrongMac { packet_id: id });
				}
			}
			let plain = plain.unwrap();
			let start = dir.header_len();
			if plain.len() != packet_data.len() - start {
				return Err(Error::WrongMac { packet_id: id });
			}
			packet_data[start..].copy_from_slice(&plain);
			packet = InPacket::new(dir, &packet_data);
		} else if crypto::must_encrypt(p_type) {
			return Err(Error::Protocol("command packet was not encrypted".into()));
		}

		let mut ack_needed = false;
		if p_type.is_command() {
			ack_needed = true;
			let complete = self.handle_command_packet(packet_data.clone())?;
			for raw in complete {
				let p = InPacket::new(dir, &raw);
				let content = p.content().to_vec();
				if content.starts_with(b"initserver ") || content == b"initserver" {
					// `initserver` also confirms `clientek` (our command id 1).
					self.ack_unacked(PacketType::Command, u16::MAX);
				}
				self.pending_events.push_back(Incoming::Command(content));
			}
		} else {
			let type_i = p_type.index();
			if p_type != PacketType::Init {
				let next = PartialPacketId { generation_id: gen_id, packet_id: id }.next();
				self.codec.incoming_p_ids[type_i] = next;
			}
			if p_type == PacketType::Ping {
				ack_needed = true;
			}
			if p_type.is_ack() {
				if let Ok(Some(ack_id)) = packet.ack_packet() {
					let target = match p_type {
						PacketType::Ack => PacketType::Command,
						PacketType::AckLow => PacketType::CommandLow,
						PacketType::Pong => PacketType::Ping,
						other => other,
					};
					self.ack_unacked(target, ack_id);
					if target != PacketType::Ping {
						self.pending_events.push_back(Incoming::Ack { packet_type: target, id: ack_id });
					}
				}
			} else if p_type.is_voice() {
				let audio = packet.audio()?;
				match audio {
					AudioData::S2C { from, codec, id, data }
					| AudioData::S2CWhisper { from, codec, id, data } => {
						self.pending_events.push_back(Incoming::Audio {
							from,
							codec,
							id,
							data: data.to_vec(),
						});
					}
					_ => {}
				}
			} else if p_type == PacketType::Init {
				match packet.s2c_init()? {
					S2CInitData::Init1 { random1, random0_r } => {
						self.pending_events.push_back(Incoming::Init1 {
							random1: *random1,
							random0_r: *random0_r,
						});
					}
					S2CInitData::Init3 { x, n, level, random2 } => {
						self.pending_events.push_back(Incoming::Init3 {
							x: *x,
							n: *n,
							level,
							random2: *random2,
						});
					}
					S2CInitData::Init127 => self.pending_events.push_back(Incoming::Init127),
				}
			}
		}

		if ack_needed {
			self.send_ack(p_type, id).await?;
		}
		Ok(())
	}

	/// Reassembles and decompresses command packets (Command and CommandLow).
	fn handle_command_packet(&mut self, mut packet_data: Vec<u8>) -> Result<Vec<Vec<u8>>> {
		let dir = Direction::S2C;
		let mut packet = InPacket::new(dir, &packet_data);
		let p_type = packet.packet_type();
		let mut id = packet.packet_id();
		let type_i = p_type.index();
		let cmd_i = if p_type == PacketType::Command { 0 } else { 1 };
		let cur_next = self.codec.incoming_p_ids[type_i].packet_id;
		if cur_next == id {
			let mut complete: Vec<Vec<u8>> = Vec::new();
			loop {
				let cur = self.codec.incoming_p_ids[type_i];
				self.codec.incoming_p_ids[type_i] = cur.next();
				let flags = packet.flags();
				let result: Option<Vec<u8>>;
				if flags.contains(Flags::FRAGMENTED) {
					if let Some(mut frag) = self.codec.fragmented_queue[cmd_i].take() {
						// Last fragment of a split command.
						frag.extend_from_slice(packet.content());
						let header = InPacket::new(dir, &frag);
						if header.flags().contains(Flags::COMPRESSED) {
							let decompressed = packets::decompress(header.content(), MAX_DECOMPRESSED_SIZE)?;
							let start = dir.header_len();
							frag.truncate(start);
							frag.extend_from_slice(&decompressed);
						}
						result = Some(frag);
					} else {
						// First fragment: keep the whole packet with its header.
						self.codec.fragmented_queue[cmd_i] = Some(packet_data.clone());
						result = None;
					}
				} else if let Some(frag) = self.codec.fragmented_queue[cmd_i].as_mut() {
					// Middle fragment.
					if frag.len() + packet.content().len() >= MAX_FRAGMENTS_LENGTH {
						return Err(Error::Decompress("fragmented command is too long".into()));
					}
					frag.extend_from_slice(packet.content());
					result = None;
				} else {
					if flags.contains(Flags::COMPRESSED) {
						let decompressed = packets::decompress(packet.content(), MAX_DECOMPRESSED_SIZE)?;
						let start = dir.header_len();
						packet_data.truncate(start);
						packet_data.extend_from_slice(&decompressed);
					}
					result = Some(packet_data.clone());
				}
				if let Some(p) = result {
					complete.push(p);
				}

				id = id.wrapping_add(1);
				let queued = self.codec.receive_queue[cmd_i]
					.iter()
					.position(|p| InPacket::new(dir, p).packet_id() == id);
				if let Some(pos) = queued {
					packet_data = self.codec.receive_queue[cmd_i].remove(pos);
					packet = InPacket::new(dir, &packet_data);
				} else {
					break;
				}
			}
			// The queued packets were appended after the first ones; the first
			// packet has to come out first.
			complete.reverse();
			Ok(complete)
		} else {
			let (limit, next_gen) = cur_next.overflowing_add(MAX_QUEUE_LEN);
			let in_queue = (!next_gen && id >= cur_next && id < limit)
				|| (next_gen && (id >= cur_next || id < limit));
			if in_queue {
				self.codec.receive_queue[cmd_i].push(packet_data);
				Ok(Vec::new())
			} else {
				Err(Error::Protocol("command packet id is outside the receive window".into()))
			}
		}
	}
}
