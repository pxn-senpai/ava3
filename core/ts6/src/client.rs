//! The TeamSpeak 6 client: handshake, identity proof and command channel.
//!
//! Handshake order:
//! 1. Init0 -> server Init1 (random numbers)
//! 2. Init2 -> server Init3 (puzzle x, n, level)
//! 3. Init4 with `clientinitiv` (our public key) -> server `initivexpand2`
//! 4. verify license chain and signature, send `clientek` -> server `initserver`

use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use rand::Rng;
use tokio::net::UdpSocket;

use crate::command::{CommandItem, CommandParser};
use crate::connection::{ConnectedParams, Connection, Incoming, PartialPacketId};
use crate::crypto::{compute_iv_mac, EccKeyPrivEd25519, EccKeyPrivP256, EccKeyPubP256};
use crate::error::{Error, Result};
use crate::license::{self, ROOT_KEY};
use crate::packets::{self, Direction, Flags, OutCommand, OutPacket, PacketType};

/// Largest puzzle level we accept; the real servers use small values.
const MAX_PUZZLE_LEVEL: u32 = 10_000_000;
/// Wait this long for a handshake answer before the packet is sent again.
const INIT_RETRY: Duration = Duration::from_millis(700);
/// How often a handshake packet is sent before giving up.
const INIT_TRIES: u32 = 12;
/// Seconds between the Unix epoch and the TeamSpeak version epoch (2013-01-01).
const VERSION_EPOCH: u32 = 1_356_998_400;

fn b64_encode(data: &[u8]) -> String {
	use base64::Engine as _;
	base64::engine::general_purpose::STANDARD.encode(data)
}

fn b64_decode(data: &[u8]) -> Result<Vec<u8>> {
	use base64::Engine as _;
	base64::engine::general_purpose::STANDARD
		.decode(data)
		.map_err(|e| Error::Base64(e.to_string()))
}

/// A connected TeamSpeak client.
pub struct Client {
	con: Connection,
	private_key: EccKeyPrivP256,
}

impl Client {
	/// Binds a local UDP socket for a server at `remote`.
	pub async fn bind(remote: SocketAddr, private_key: EccKeyPrivP256) -> Result<Self> {
		let local: SocketAddr = if remote.is_ipv4() {
			"0.0.0.0:0".parse().expect("valid bind address")
		} else {
			"[::]:0".parse().expect("valid bind address")
		};
		let socket = UdpSocket::bind(local).await.map_err(|e| Error::Network(e.to_string()))?;
		Ok(Self { con: Connection::new(socket, remote), private_key })
	}

	/// Wraps an existing connection (used by tests).
	pub fn from_connection(con: Connection, private_key: EccKeyPrivP256) -> Self {
		Self { con, private_key }
	}

	pub fn client_id(&self) -> Option<u16> {
		self.con.client_id()
	}

	pub fn connection(&self) -> &Connection {
		&self.con
	}

	/// The next item from the server.
	pub async fn next(&mut self) -> Result<Incoming> {
		let item = self.con.next().await?;
		if let Incoming::Command(content) = &item {
			if content.starts_with(b"initserver ") || content == b"initserver" {
				if let Some(c_id) = parse_aclid(content) {
					self.con.set_client_id(c_id);
				}
			}
		}
		Ok(item)
	}

	/// Sends a command. The packet is resent until the server acknowledges it.
	pub async fn send_command(&mut self, cmd: OutCommand) -> Result<PartialPacketId> {
		self.con.send_packet(cmd.into_packet()).await
	}

	/// Runs the full handshake and installs the encryption keys.
	pub async fn connect(&mut self) -> Result<()> {
		let timestamp = std::time::SystemTime::now()
			.duration_since(std::time::UNIX_EPOCH)
			.map(|d| d.as_secs() as u32)
			.unwrap_or(0);
		let version = timestamp.wrapping_sub(VERSION_EPOCH);
		let random0: [u8; 4] = rand::thread_rng().gen();
		let init0 = packets::c2s_init0(version, timestamp, random0);

		loop {
			// --- Init0 -> Init1
			self.con.send_untracked(init0.clone()).await?;
			let (random1, random0_r) = self.wait_init1(&init0).await?;

			// --- Init2 -> Init3
			let init2 = packets::c2s_init2(version, &random1, random0_r);
			self.con.send_untracked(init2.clone()).await?;
			match self.wait_init3(&init2).await? {
				Init3::Restart => continue,
				Init3::Puzzle { x, n, level, random2 } => {
					if level > MAX_PUZZLE_LEVEL {
						return Err(Error::Protocol(format!("puzzle level {level} is too high")));
					}
					let alpha: [u8; 10] = rand::thread_rng().gen();
					let y = solve_puzzle(&x, &n, level);
					let omega = self.private_key.to_pub().to_tomcrypt();
					let ip = local_global_ip(self.con.remote_addr());
					let init4 = packets::c2s_init4(version, &x, &n, level, &random2, &y, &alpha, &omega, &ip);
					self.con.send_untracked(init4.clone()).await?;
					return self.finish_handshake(&init4, &alpha).await;
				}
			}
		}
	}

	async fn wait_init1(&mut self, resend: &OutPacket) -> Result<([u8; 16], [u8; 4])> {
		let mut tries = 0;
		loop {
			match tokio::time::timeout(INIT_RETRY, self.con.next()).await {
				Ok(item) => match item? {
					Incoming::Init1 { random1, random0_r } => return Ok((random1, random0_r)),
					Incoming::Init127 => continue,
					_ => {}
				},
				Err(_) => {
					tries += 1;
					if tries > INIT_TRIES {
						return Err(Error::Timeout("waiting for Init1"));
					}
					self.con.send_untracked(resend.clone()).await?;
				}
			}
		}
	}

	async fn wait_init3(&mut self, resend: &OutPacket) -> Result<Init3> {
		let mut tries = 0;
		loop {
			match tokio::time::timeout(INIT_RETRY, self.con.next()).await {
				Ok(item) => match item? {
					Incoming::Init3 { x, n, level, random2 } => {
						return Ok(Init3::Puzzle { x, n, level, random2 });
					}
					Incoming::Init127 => return Ok(Init3::Restart),
					_ => {}
				},
				Err(_) => {
					tries += 1;
					if tries > INIT_TRIES {
						return Err(Error::Timeout("waiting for Init3"));
					}
					self.con.send_untracked(resend.clone()).await?;
				}
			}
		}
	}

	/// Handles `initivexpand2`, sends `clientek` and waits for `initserver`.
	async fn finish_handshake(&mut self, init4: &OutPacket, alpha: &[u8; 10]) -> Result<()> {
		let mut tries = 0;
		let mut clientek_sent = false;

		loop {
			let item = match tokio::time::timeout(INIT_RETRY, self.con.next()).await {
				Ok(item) => item?,
				Err(_) => {
					tries += 1;
					if tries > INIT_TRIES {
						return Err(Error::Timeout("waiting for initivexpand2 / initserver"));
					}
					// After clientek the connection resends the command on its own.
					if !clientek_sent {
						self.con.send_untracked(init4.clone()).await?;
					}
					continue;
				}
			};

			match item {
				Incoming::Command(content) => {
					let (name, args) = CommandParser::new(&content);
					if clientek_sent || name != b"initivexpand2" {
						continue;
					}
					let expand = parse_expand(args)?;
					let server_ek = license::derive_public_key(&expand.license, &expand.root)?;
					let ek = EccKeyPrivEd25519::create();
					let (iv, mac) = compute_iv_mac(alpha, &expand.beta, &ek, &server_ek);
					self.con.set_params(ConnectedParams::new(expand.server_key, iv, mac));

					let ek_pub = ek.to_pub();
					let mut all = Vec::with_capacity(32 + 54);
					all.extend_from_slice(ek_pub.0.as_bytes());
					all.extend_from_slice(&expand.beta);
					let proof = self.private_key.sign(&all);
					let mut cmd = OutCommand::new(Direction::C2S, Flags::empty(), PacketType::Command, "clientek");
					cmd.write_arg("ek", &b64_encode(ek_pub.0.as_bytes()));
					cmd.write_arg("proof", &b64_encode(&proof));
					self.con.send_packet(cmd.into_packet()).await?;
					clientek_sent = true;
				}
				// The server's ack for `clientek` (our command id 1) ends the handshake.
				Incoming::Ack { packet_type: PacketType::Command, id } if clientek_sent && id >= 1 => {
					self.con.set_connected();
					return Ok(());
				}
				_ => {}
			}
		}
	}

	/// Waits for the server to disconnect us. Returns when the connection is gone.
	pub async fn wait_disconnect(&mut self) -> Result<()> {
		loop {
			match self.con.next().await {
				Ok(_) => {}
				Err(Error::Timeout(_)) => return Ok(()),
				Err(e) => return Err(e),
			}
		}
	}
}

enum Init3 {
	Puzzle { x: [u8; 64], n: [u8; 64], level: u32, random2: [u8; 100] },
	Restart,
}

/// Reads the `aclid` argument of an `initserver` command.
fn parse_aclid(content: &[u8]) -> Option<u16> {
	let (_, args) = CommandParser::new(content);
	for item in args {
		if let CommandItem::Argument(arg) = item {
			if arg.name() == b"aclid" {
				return std::str::from_utf8(arg.value().get_raw()).ok()?.parse::<u16>().ok();
			}
		}
	}
	None
}

/// The fields of the server's `initivexpand2` command, after checking them.
struct Expand {
	beta: [u8; 54],
	server_key: EccKeyPubP256,
	license: Vec<u8>,
	root: [u8; 32],
}

fn parse_expand(args: CommandParser) -> Result<Expand> {
	let mut l: Option<Vec<u8>> = None;
	let mut beta: Option<Vec<u8>> = None;
	let mut server_key: Option<EccKeyPubP256> = None;
	let mut proof: Option<Vec<u8>> = None;
	let mut ot = false;
	let mut root: Option<[u8; 32]> = None;
	for item in args {
		let CommandItem::Argument(arg) = item else {
			return Err(Error::Protocol("initivexpand2 has more than one command".into()));
		};
		match arg.name() {
			b"l" => l = Some(b64_decode(arg.value().get().as_ref())?),
			b"beta" => beta = Some(b64_decode(arg.value().get().as_ref())?),
			b"omega" => server_key = Some(EccKeyPubP256::from_ts(arg.value().get_str()?.as_ref())?),
			b"proof" => proof = Some(b64_decode(arg.value().get().as_ref())?),
			b"ot" => ot = arg.value().get_raw() == b"1",
			b"root" => {
				let data = b64_decode(arg.value().get().as_ref())?;
				if data.len() != 32 {
					return Err(Error::Protocol("root key must be 32 bytes".into()));
				}
				let mut key = [0u8; 32];
				key.copy_from_slice(&data);
				root = Some(key);
			}
			_ => {}
		}
	}
	if !ot {
		return Err(Error::Protocol("the server is too old (no ot=1)".into()));
	}
	let (license, beta_vec, server_key, proof) = match (l, beta, server_key, proof) {
		(Some(l), Some(b), Some(k), Some(p)) => (l, b, k, p),
		_ => return Err(Error::Protocol("initivexpand2 is missing arguments".into())),
	};
	server_key.verify(&license, &proof)?;
	if beta_vec.len() != 54 {
		return Err(Error::Protocol("beta must be 54 bytes".into()));
	}
	let mut beta_arr = [0u8; 54];
	beta_arr.copy_from_slice(&beta_vec);
	Ok(Expand {
		beta: beta_arr,
		server_key,
		license,
		root: root.unwrap_or(ROOT_KEY),
	})
}

/// Solves `y = x ^ (2 ^ level) mod n` and returns y as 64 big-endian bytes.
fn solve_puzzle(x: &[u8; 64], n: &[u8; 64], level: u32) -> [u8; 64] {
	use num_bigint::BigUint;
	let xi = BigUint::from_bytes_be(x);
	let ni = BigUint::from_bytes_be(n);
	let exponent = BigUint::from(1u8) << (level as usize);
	let yi = xi.modpow(&exponent, &ni);
	let bytes = yi.to_bytes_be();
	let mut y = [0u8; 64];
	if bytes.len() <= 64 {
		y[64 - bytes.len()..].copy_from_slice(&bytes);
	}
	y
}

fn is_global_ip(ip: IpAddr) -> bool {
	match ip {
		IpAddr::V4(v4) => {
			!(v4.is_private()
				|| v4.is_loopback()
				|| v4.is_link_local()
				|| v4.is_unspecified()
				|| v4.is_broadcast()
				|| v4.is_multicast())
		}
		IpAddr::V6(v6) => {
			!(v6.is_loopback()
				|| v6.is_unspecified()
				|| v6.is_multicast()
				|| (v6.segments()[0] & 0xfe00) == 0xfc00
				|| (v6.segments()[0] & 0xffc0) == 0xfe80)
		}
	}
}

/// Our IP address as the server would see it, or an empty string when it is not a public one.
fn local_global_ip(remote: SocketAddr) -> String {
	let bind: SocketAddr = if remote.is_ipv4() {
		"0.0.0.0:0".parse().expect("valid bind address")
	} else {
		"[::]:0".parse().expect("valid bind address")
	};
	let Ok(socket) = std::net::UdpSocket::bind(bind) else { return String::new() };
	if socket.connect(remote).is_err() {
		return String::new();
	}
	match socket.local_addr() {
		Ok(addr) if is_global_ip(addr.ip()) => addr.ip().to_string(),
		_ => String::new(),
	}
}
