//! UDP packets of the TeamSpeak 6 client protocol.
//!
//! Header layout (all numbers are big-endian):
//!
//! | bytes | field |
//! |---|---|
//! | 0..8 | MAC (8 bytes; `TS3INIT1` for init packets, all zero when unencrypted) |
//! | 8..10 | packet id |
//! | 10..12 | client id (only client -> server packets) |
//! | next | packet type in the low nibble, flags in the high nibble |
//!
//! So a server -> client header is 11 bytes and a client -> server header is 13 bytes.

use std::io::Cursor;

use bitflags::bitflags;
use quicklz::CompressionLevel;

use crate::command::write_escaped;
use crate::error::{Error, Result};
use crate::{MAX_DECOMPRESSED_SIZE, MAX_PACKET_SIZE};

/// Length of a server -> client header.
pub const S2C_HEADER_LEN: usize = 11;
/// Length of a client -> server header.
pub const C2S_HEADER_LEN: usize = 13;
/// Packet id used by every init packet.
pub const INIT_PACKET_ID: u16 = 0x65;
/// Magic bytes that start every init packet.
pub const INIT_MAC: &[u8; 8] = b"TS3INIT1";

#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum Direction {
	/// Server to client.
	S2C,
	/// Client to server.
	C2S,
}

impl Direction {
	#[inline]
	pub fn header_len(self) -> usize {
		match self {
			Direction::S2C => S2C_HEADER_LEN,
			Direction::C2S => C2S_HEADER_LEN,
		}
	}

	#[inline]
	pub fn reverse(self) -> Self {
		match self {
			Direction::S2C => Direction::C2S,
			Direction::C2S => Direction::S2C,
		}
	}
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
#[repr(u8)]
pub enum PacketType {
	Voice = 0,
	VoiceWhisper = 1,
	Command = 2,
	CommandLow = 3,
	Ping = 4,
	Pong = 5,
	Ack = 6,
	AckLow = 7,
	Init = 8,
}

impl PacketType {
	pub fn from_u8(v: u8) -> Option<Self> {
		Some(match v {
			0 => PacketType::Voice,
			1 => PacketType::VoiceWhisper,
			2 => PacketType::Command,
			3 => PacketType::CommandLow,
			4 => PacketType::Ping,
			5 => PacketType::Pong,
			6 => PacketType::Ack,
			7 => PacketType::AckLow,
			8 => PacketType::Init,
			_ => return None,
		})
	}

	#[inline]
	pub fn as_u8(self) -> u8 {
		self as u8
	}

	/// Index into the per-type packet id tables (Init has no slot).
	#[inline]
	pub fn index(self) -> usize {
		self as usize
	}

	#[inline]
	pub fn is_command(self) -> bool {
		matches!(self, PacketType::Command | PacketType::CommandLow)
	}

	#[inline]
	pub fn is_ack(self) -> bool {
		matches!(self, PacketType::Ack | PacketType::AckLow | PacketType::Pong)
	}

	#[inline]
	pub fn is_voice(self) -> bool {
		matches!(self, PacketType::Voice | PacketType::VoiceWhisper)
	}
}

bitflags! {
	pub struct Flags: u8 {
		const UNENCRYPTED = 0x80;
		const COMPRESSED = 0x40;
		const NEWPROTOCOL = 0x20;
		const FRAGMENTED = 0x10;
	}
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
#[repr(u8)]
pub enum CodecType {
	SpeexNarrowband = 0,
	SpeexWideband = 1,
	SpeexUltrawideband = 2,
	CeltMono = 3,
	/// Mono, 48 kHz. This is what TeamSpeak 6 uses for normal voice.
	OpusVoice = 4,
	/// Stereo, 48 kHz, for music.
	OpusMusic = 5,
}

impl CodecType {
	pub fn from_u8(v: u8) -> Option<Self> {
		Some(match v {
			0 => CodecType::SpeexNarrowband,
			1 => CodecType::SpeexWideband,
			2 => CodecType::SpeexUltrawideband,
			3 => CodecType::CeltMono,
			4 => CodecType::OpusVoice,
			5 => CodecType::OpusMusic,
			_ => return None,
		})
	}

	#[inline]
	pub fn as_u8(self) -> u8 {
		self as u8
	}
}

// ---------------------------------------------------------------------------
// Reading packets
// ---------------------------------------------------------------------------

/// A received UDP packet.
#[derive(Clone, Copy)]
pub struct InPacket<'a> {
	dir: Direction,
	data: &'a [u8],
}

impl<'a> InPacket<'a> {
	/// Checks the basic shape (length and packet type) and returns the packet.
	#[inline]
	pub fn try_new(dir: Direction, data: &'a [u8]) -> Result<Self> {
		let header_len = dir.header_len();
		if data.len() < header_len {
			return Err(Error::PacketTooShort(data.len()));
		}
		let p_type = data[header_len - 1] & 0x0f;
		if PacketType::from_u8(p_type).is_none() {
			return Err(Error::UnknownPacketType(p_type));
		}
		Ok(Self { dir, data })
	}

	/// Same as [`try_new`](Self::try_new) but for data that is known to be valid.
	#[inline]
	pub fn new(dir: Direction, data: &'a [u8]) -> Self {
		Self { dir, data }
	}

	#[inline]
	pub fn direction(&self) -> Direction {
		self.dir
	}

	#[inline]
	pub fn data(&self) -> &'a [u8] {
		self.data
	}

	#[inline]
	fn type_offset(&self) -> usize {
		match self.dir {
			Direction::S2C => 10,
			Direction::C2S => 12,
		}
	}

	#[inline]
	pub fn mac(&self) -> &'a [u8; 8] {
		self.data[..8].try_into().unwrap()
	}

	#[inline]
	pub fn packet_id(&self) -> u16 {
		u16::from_be_bytes([self.data[8], self.data[9]])
	}

	#[inline]
	pub fn client_id(&self) -> Option<u16> {
		match self.dir {
			Direction::S2C => None,
			Direction::C2S => Some(u16::from_be_bytes([self.data[10], self.data[11]])),
		}
	}

	#[inline]
	pub fn flags(&self) -> Flags {
		Flags::from_bits_truncate(self.data[self.type_offset()] & 0xf0)
	}

	#[inline]
	pub fn packet_type(&self) -> PacketType {
		PacketType::from_u8(self.data[self.type_offset()] & 0x0f).unwrap()
	}

	/// Everything from the packet id to the type byte. This is the associated data
	/// of the packet encryption.
	#[inline]
	pub fn get_meta(&self) -> &'a [u8] {
		match self.dir {
			// packet id (2 bytes) and type byte (1 byte)
			Direction::S2C => &self.data[8..11],
			// packet id, client id (2 bytes) and the type byte
			Direction::C2S => &self.data[8..13],
		}
	}

	#[inline]
	pub fn content(&self) -> &'a [u8] {
		&self.data[self.dir.header_len()..]
	}

	/// The id this packet acknowledges, if it is an ack/pong or an init answer.
	pub fn ack_packet(&self) -> Result<Option<u16>> {
		let p_type = self.packet_type();
		if p_type.is_ack() {
			if self.content().len() < 2 {
				return Err(Error::ContentTooShort(self.content().len()));
			}
			return Ok(Some(u16::from_be_bytes([self.content()[0], self.content()[1]])));
		}
		if p_type == PacketType::Init {
			match self.dir {
				Direction::S2C => {
					let step = *self.content().first().ok_or(Error::ContentTooShort(self.content().len()))?;
					let ack = match step {
						1 => 0,
						3 | 127 => 2,
						_ => return Err(Error::InvalidInitStep(step)),
					};
					Ok(Some(ack))
				}
				Direction::C2S => {
					if self.content().len() < 5 {
						return Err(Error::ContentTooShort(self.content().len()));
					}
					match self.content()[4] {
						0 => Ok(None),
						2 => Ok(Some(1)),
						4 => Ok(Some(3)),
						step => Err(Error::InvalidInitStep(step)),
					}
				}
			}
		} else {
			Ok(None)
		}
	}

	/// Reads the voice header of a voice packet.
	pub fn audio(&self) -> Result<AudioData<'a>> {
		let newprotocol = self.flags().contains(Flags::NEWPROTOCOL);
		AudioData::parse(self.packet_type(), newprotocol, self.dir, self.content())
	}

	/// Reads a server -> client init packet.
	pub fn s2c_init(&self) -> Result<S2CInitData<'a>> {
		if self.dir != Direction::S2C {
			return Err(Error::WrongDirection);
		}
		if self.packet_type() != PacketType::Init {
			return Err(Error::WrongPacketType);
		}
		if self.mac() != INIT_MAC {
			return Err(Error::WrongInitMac);
		}
		let content = self.content();
		let step = *content.first().ok_or(Error::ContentTooShort(content.len()))?;
		match step {
			1 => {
				if content.len() < 21 {
					return Err(Error::ContentTooShort(content.len()));
				}
				Ok(S2CInitData::Init1 {
					random1: content[1..17].try_into().unwrap(),
					random0_r: content[17..21].try_into().unwrap(),
				})
			}
			3 => {
				if content.len() < 233 {
					return Err(Error::ContentTooShort(content.len()));
				}
				Ok(S2CInitData::Init3 {
					x: content[1..65].try_into().unwrap(),
					n: content[65..129].try_into().unwrap(),
					level: u32::from_be_bytes(content[129..133].try_into().unwrap()),
					random2: content[133..233].try_into().unwrap(),
				})
			}
			127 => Ok(S2CInitData::Init127),
			other => Err(Error::InvalidInitStep(other)),
		}
	}

	/// Reads a client -> server init packet. Used by tests and by the server side.
	pub fn c2s_init(&self) -> Result<C2SInitData<'a>> {
		if self.dir != Direction::C2S {
			return Err(Error::WrongDirection);
		}
		if self.packet_type() != PacketType::Init {
			return Err(Error::WrongPacketType);
		}
		if self.mac() != INIT_MAC {
			return Err(Error::WrongInitMac);
		}
		let content = self.content();
		if content.len() < 5 {
			return Err(Error::ContentTooShort(content.len()));
		}
		let version = u32::from_be_bytes(content[0..4].try_into().unwrap());
		match content[4] {
			0 => {
				if content.len() < 13 {
					return Err(Error::ContentTooShort(content.len()));
				}
				Ok(C2SInitData::Init0 {
					version,
					timestamp: u32::from_be_bytes(content[5..9].try_into().unwrap()),
					random0: content[9..13].try_into().unwrap(),
				})
			}
			2 => {
				if content.len() < 25 {
					return Err(Error::ContentTooShort(content.len()));
				}
				Ok(C2SInitData::Init2 {
					version,
					random1: content[5..21].try_into().unwrap(),
					random0_r: content[21..25].try_into().unwrap(),
				})
			}
			4 => {
				// version(4) step(1) x(64) n(64) level(4) random2(100) y(64) = 301
				if content.len() < 301 {
					return Err(Error::ContentTooShort(content.len()));
				}
				Ok(C2SInitData::Init4 {
					version,
					x: content[5..69].try_into().unwrap(),
					n: content[69..133].try_into().unwrap(),
					level: u32::from_be_bytes(content[133..137].try_into().unwrap()),
					random2: content[137..237].try_into().unwrap(),
					y: content[237..301].try_into().unwrap(),
					command: &content[301..],
				})
			}
			other => Err(Error::InvalidInitStep(other)),
		}
	}
}

/// A server -> client init packet.
#[derive(Clone, Debug)]
pub enum S2CInitData<'a> {
	Init1 { random1: &'a [u8; 16], random0_r: &'a [u8; 4] },
	Init3 { x: &'a [u8; 64], n: &'a [u8; 64], level: u32, random2: &'a [u8; 100] },
	Init127,
}

impl S2CInitData<'_> {
	pub fn step(&self) -> u8 {
		match self {
			S2CInitData::Init1 { .. } => 1,
			S2CInitData::Init3 { .. } => 3,
			S2CInitData::Init127 => 127,
		}
	}
}

/// A client -> server init packet.
#[derive(Clone, Debug)]
pub enum C2SInitData<'a> {
	Init0 { version: u32, timestamp: u32, random0: &'a [u8; 4] },
	Init2 { version: u32, random1: &'a [u8; 16], random0_r: &'a [u8; 4] },
	Init4 {
		version: u32,
		x: &'a [u8; 64],
		n: &'a [u8; 64],
		level: u32,
		random2: &'a [u8; 100],
		y: &'a [u8; 64],
		command: &'a [u8],
	},
}

impl C2SInitData<'_> {
	pub fn step(&self) -> u8 {
		match self {
			C2SInitData::Init0 { .. } => 0,
			C2SInitData::Init2 { .. } => 2,
			C2SInitData::Init4 { .. } => 4,
		}
	}
}

// ---------------------------------------------------------------------------
// Writing packets
// ---------------------------------------------------------------------------

/// A packet that is being built or was already received and is passed on.
#[derive(Clone, Debug, Eq, PartialEq, Hash)]
pub struct OutPacket {
	dir: Direction,
	data: Vec<u8>,
}

impl OutPacket {
	/// Builds a packet with a given MAC, id, client id and type.
	pub fn new(
		mac: [u8; 8], packet_id: u16, client_id: Option<u16>, flags: Flags, p_type: PacketType,
	) -> Self {
		let dir = if client_id.is_some() { Direction::C2S } else { Direction::S2C };
		let mut res = Self::new_with_dir(dir, flags, p_type);
		res.data[..8].copy_from_slice(&mac);
		res.set_packet_id(packet_id);
		if let Some(cid) = client_id {
			res.set_client_id(cid);
		}
		res
	}

	/// Builds an empty packet with a zeroed header.
	pub fn new_with_dir(dir: Direction, flags: Flags, p_type: PacketType) -> Self {
		let mut res = Self { dir, data: vec![0; dir.header_len()] };
		res.set_flags(flags);
		res.set_packet_type(p_type);
		res
	}

	/// Wraps raw bytes that already contain a complete header.
	pub fn new_from_data(dir: Direction, data: Vec<u8>) -> Self {
		Self { dir, data }
	}

	pub fn into_vec(self) -> Vec<u8> {
		self.data
	}

	#[inline]
	pub fn direction(&self) -> Direction {
		self.dir
	}

	#[inline]
	pub fn data(&self) -> &[u8] {
		&self.data
	}

	#[inline]
	pub fn data_mut(&mut self) -> &mut Vec<u8> {
		&mut self.data
	}

	#[inline]
	pub fn header_bytes(&self) -> &[u8] {
		&self.data[..self.dir.header_len()]
	}

	/// The bytes between the packet id and the type; associated data for encryption.
	#[inline]
	pub fn header_meta(&self) -> &[u8] {
		match self.dir {
			Direction::S2C => &self.data[8..11],
			Direction::C2S => &self.data[8..13],
		}
	}

	#[inline]
	pub fn content(&self) -> &[u8] {
		&self.data[self.dir.header_len()..]
	}

	#[inline]
	pub fn content_mut(&mut self) -> &mut [u8] {
		let off = self.dir.header_len();
		&mut self.data[off..]
	}

	#[inline]
	pub fn mac(&self) -> &[u8; 8] {
		self.data[..8].try_into().unwrap()
	}

	#[inline]
	pub fn mac_mut(&mut self) -> &mut [u8; 8] {
		(&mut self.data[..8]).try_into().unwrap()
	}

	#[inline]
	fn type_offset(&self) -> usize {
		match self.dir {
			Direction::S2C => 10,
			Direction::C2S => 12,
		}
	}

	#[inline]
	pub fn packet_id(&self) -> u16 {
		u16::from_be_bytes([self.data[8], self.data[9]])
	}

	#[inline]
	pub fn set_packet_id(&mut self, id: u16) {
		self.data[8..10].copy_from_slice(&id.to_be_bytes());
	}

	/// Alias kept short because packet building code sets this often.
	#[inline]
	pub fn packet_id_set(&mut self, id: u16) {
		self.set_packet_id(id);
	}

	#[inline]
	pub fn client_id(&self) -> Option<u16> {
		match self.dir {
			Direction::S2C => None,
			Direction::C2S => Some(u16::from_be_bytes([self.data[10], self.data[11]])),
		}
	}

	#[inline]
	pub fn set_client_id(&mut self, id: u16) {
		assert_eq!(self.dir, Direction::C2S, "client id is only valid in client to server packets");
		self.data[10..12].copy_from_slice(&id.to_be_bytes());
	}

	#[inline]
	pub fn flags(&self) -> Flags {
		Flags::from_bits_truncate(self.data[self.type_offset()] & 0xf0)
	}

	#[inline]
	pub fn set_flags(&mut self, flags: Flags) {
		let off = self.type_offset();
		self.data[off] = (self.data[off] & 0x0f) | flags.bits();
	}

	#[inline]
	pub fn packet_type(&self) -> PacketType {
		PacketType::from_u8(self.data[self.type_offset()] & 0x0f).unwrap()
	}

	#[inline]
	pub fn set_packet_type(&mut self, p_type: PacketType) {
		let off = self.type_offset();
		self.data[off] = (self.data[off] & 0xf0) | p_type.as_u8();
	}

	/// A view of this packet as a received packet.
	pub fn as_in(&self) -> InPacket<'_> {
		InPacket::new(self.dir, &self.data)
	}
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/// A command packet being built: `name key=value key2=value2`.
#[derive(Clone, Debug)]
pub struct OutCommand(pub OutPacket);

impl OutCommand {
	pub fn new(dir: Direction, flags: Flags, p_type: PacketType, name: &str) -> Self {
		let mut packet = OutPacket::new_with_dir(dir, Flags::empty(), p_type);
		packet.set_flags(flags);
		packet.data.extend_from_slice(name.as_bytes());
		Self(packet)
	}

	/// Appends an argument. The value is escaped. An empty value leaves the `=` away.
	pub fn write_arg(&mut self, name: &str, value: &dyn std::fmt::Display) {
		let text = value.to_string();
		self.write_bin_arg(name, text.as_bytes());
	}

	/// Appends an argument with a byte value. The value is escaped.
	pub fn write_bin_arg(&mut self, name: &str, value: &[u8]) {
		if !self.0.content().is_empty() && self.0.content().last() != Some(&b'|') {
			self.0.data.push(b' ');
		}
		self.0.data.extend_from_slice(name.as_bytes());
		if !value.is_empty() {
			self.0.data.push(b'=');
			write_escaped(&mut self.0.data, value);
		}
	}

	/// Starts the next command in the same packet with `|`.
	pub fn start_new_part(&mut self) {
		self.0.data.push(b'|');
	}

	pub fn as_packet(&self) -> &OutPacket {
		&self.0
	}

	pub fn into_packet(self) -> OutPacket {
		self.0
	}
}

// ---------------------------------------------------------------------------
// Init packets
// ---------------------------------------------------------------------------

fn new_init(dir: Direction) -> OutPacket {
	let mut packet = OutPacket::new_with_dir(dir, Flags::empty(), PacketType::Init);
	packet.mac_mut().copy_from_slice(INIT_MAC);
	packet.set_packet_id(INIT_PACKET_ID);
	packet
}

/// Client -> server Init0: version, timestamp and 4 random bytes.
pub fn c2s_init0(version: u32, timestamp: u32, random0: [u8; 4]) -> OutPacket {
	let mut res = new_init(Direction::C2S);
	let content = res.data_mut();
	content.extend_from_slice(&version.to_be_bytes());
	content.push(0);
	content.extend_from_slice(&timestamp.to_be_bytes());
	content.extend_from_slice(&random0);
	content.extend_from_slice(&[0u8; 8]);
	res
}

/// Client -> server Init2: answers the server's Init1 challenge.
pub fn c2s_init2(version: u32, random1: &[u8; 16], random0_r: [u8; 4]) -> OutPacket {
	let mut res = new_init(Direction::C2S);
	let content = res.data_mut();
	content.extend_from_slice(&version.to_be_bytes());
	content.push(2);
	content.extend_from_slice(random1);
	content.extend_from_slice(&random0_r);
	res
}

/// Client -> server Init4: puzzle answer (y), the identity and the first command (`clientinitiv`).
#[allow(clippy::too_many_arguments)]
pub fn c2s_init4(
	version: u32, x: &[u8; 64], n: &[u8; 64], level: u32, random2: &[u8; 100], y: &[u8; 64],
	alpha: &[u8], omega: &[u8], ip: &str,
) -> OutPacket {
	let mut res = new_init(Direction::C2S);
	let content = res.data_mut();
	content.extend_from_slice(&version.to_be_bytes());
	content.push(4);
	content.extend_from_slice(x);
	content.extend_from_slice(n);
	content.extend_from_slice(&level.to_be_bytes());
	content.extend_from_slice(random2);
	content.extend_from_slice(y);
	let ip = if ip.is_empty() { String::new() } else { format!("={ip}") };
	let command = format!(
		"clientinitiv alpha={} omega={} ot=1 ip{}",
		b64(alpha),
		b64(omega),
		ip
	);
	content.extend_from_slice(command.as_bytes());
	res
}

/// Server -> client Init1 (used by the fake server in tests).
pub fn s2c_init1(random1: &[u8; 16], random0_r: [u8; 4]) -> OutPacket {
	let mut res = new_init(Direction::S2C);
	let content = res.data_mut();
	content.push(1);
	content.extend_from_slice(random1);
	content.extend_from_slice(&random0_r);
	res
}

/// Server -> client Init3: puzzle numbers (x, n, level) and 100 random bytes.
pub fn s2c_init3(x: &[u8; 64], n: &[u8; 64], level: u32, random2: &[u8; 100]) -> OutPacket {
	let mut res = new_init(Direction::S2C);
	let content = res.data_mut();
	content.push(3);
	content.extend_from_slice(x);
	content.extend_from_slice(n);
	content.extend_from_slice(&level.to_be_bytes());
	content.extend_from_slice(random2);
	res
}

/// An ack (for Command), ack-low (for CommandLow) or pong (for Ping).
pub fn ack_packet(dir: Direction, for_type: PacketType, packet_id: u16) -> OutPacket {
	let p_type = match for_type {
		PacketType::Command => PacketType::Ack,
		PacketType::CommandLow => PacketType::AckLow,
		PacketType::Ping => PacketType::Pong,
		other => panic!("cannot acknowledge packet type {other:?}"),
	};
	let mut res = OutPacket::new_with_dir(dir, Flags::empty(), p_type);
	res.data.extend_from_slice(&packet_id.to_be_bytes());
	res
}

fn b64(bytes: &[u8]) -> String {
	use base64::Engine as _;
	base64::engine::general_purpose::STANDARD.encode(bytes)
}

// ---------------------------------------------------------------------------
// Voice packets
// ---------------------------------------------------------------------------

/// The client or server voice header inside a voice packet.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AudioData<'a> {
	C2S {
		id: u16,
		codec: CodecType,
		data: &'a [u8],
	},
	C2SWhisper {
		id: u16,
		codec: CodecType,
		channels: Vec<u64>,
		clients: Vec<u16>,
		data: &'a [u8],
	},
	/// Whisper with the `NEWPROTOCOL` flag: one target id of 64 bits.
	C2SWhisperNew {
		id: u16,
		codec: CodecType,
		whisper_type: u8,
		target: u8,
		target_id: u64,
		data: &'a [u8],
	},
	S2C {
		id: u16,
		from: u16,
		codec: CodecType,
		data: &'a [u8],
	},
	S2CWhisper {
		id: u16,
		from: u16,
		codec: CodecType,
		data: &'a [u8],
	},
}

impl<'a> AudioData<'a> {
	pub fn parse(p_type: PacketType, newprotocol: bool, dir: Direction, content: &'a [u8]) -> Result<Self> {
		if content.len() < 2 {
			return Err(Error::ContentTooShort(content.len()));
		}
		let id = u16::from_be_bytes([content[0], content[1]]);
		if p_type == PacketType::Voice {
			match dir {
				Direction::S2C => {
					if content.len() < 5 {
						return Err(Error::ContentTooShort(content.len()));
					}
					let from = u16::from_be_bytes([content[2], content[3]]);
					let codec = CodecType::from_u8(content[4]).ok_or(Error::UnknownCodec(content[4]))?;
					Ok(AudioData::S2C { id, from, codec, data: &content[5..] })
				}
				Direction::C2S => {
					if content.len() < 3 {
						return Err(Error::ContentTooShort(content.len()));
					}
					let codec = CodecType::from_u8(content[2]).ok_or(Error::UnknownCodec(content[2]))?;
					Ok(AudioData::C2S { id, codec, data: &content[3..] })
				}
			}
		} else if dir == Direction::S2C {
			if content.len() < 5 {
				return Err(Error::ContentTooShort(content.len()));
			}
			let from = u16::from_be_bytes([content[2], content[3]]);
			let codec = CodecType::from_u8(content[4]).ok_or(Error::UnknownCodec(content[4]))?;
			Ok(AudioData::S2CWhisper { id, from, codec, data: &content[5..] })
		} else {
			if content.len() < 3 {
				return Err(Error::ContentTooShort(content.len()));
			}
			let codec = CodecType::from_u8(content[2]).ok_or(Error::UnknownCodec(content[2]))?;
			if newprotocol {
				if content.len() < 13 {
					return Err(Error::ContentTooShort(content.len()));
				}
				let target_id = u64::from_be_bytes(content[5..13].try_into().unwrap());
				Ok(AudioData::C2SWhisperNew {
					id,
					codec,
					whisper_type: content[3],
					target: content[4],
					target_id,
					data: &content[13..],
				})
			} else {
				if content.len() < 5 {
					return Err(Error::ContentTooShort(content.len()));
				}
				let channel_count = content[3] as usize;
				let client_count = content[4] as usize;
				let channel_off = 5;
				let client_off = channel_off + channel_count * 8;
				let off = client_off + client_count * 2;
				if content.len() < off {
					return Err(Error::ContentTooShort(content.len()));
				}
				let channels = (0..channel_count)
					.map(|i| {
						let at = channel_off + i * 8;
						u64::from_be_bytes(content[at..at + 8].try_into().unwrap())
					})
					.collect();
				let clients = (0..client_count)
					.map(|i| {
						let at = client_off + i * 2;
						u16::from_be_bytes(content[at..at + 2].try_into().unwrap())
					})
					.collect();
				Ok(AudioData::C2SWhisper { id, codec, channels, clients, data: &content[off..] })
			}
		}
	}

	#[inline]
	pub fn codec(&self) -> CodecType {
		match self {
			AudioData::C2S { codec, .. }
			| AudioData::C2SWhisper { codec, .. }
			| AudioData::C2SWhisperNew { codec, .. }
			| AudioData::S2C { codec, .. }
			| AudioData::S2CWhisper { codec, .. } => *codec,
		}
	}

	#[inline]
	pub fn id(&self) -> u16 {
		match self {
			AudioData::C2S { id, .. }
			| AudioData::C2SWhisper { id, .. }
			| AudioData::C2SWhisperNew { id, .. }
			| AudioData::S2C { id, .. }
			| AudioData::S2CWhisper { id, .. } => *id,
		}
	}

	#[inline]
	pub fn data(&self) -> &'a [u8] {
		match self {
			AudioData::C2S { data, .. }
			| AudioData::C2SWhisper { data, .. }
			| AudioData::C2SWhisperNew { data, .. }
			| AudioData::S2C { data, .. }
			| AudioData::S2CWhisper { data, .. } => data,
		}
	}

	pub fn direction(&self) -> Direction {
		match self {
			AudioData::C2S { .. }
			| AudioData::C2SWhisper { .. }
			| AudioData::C2SWhisperNew { .. } => Direction::C2S,
			AudioData::S2C { .. } | AudioData::S2CWhisper { .. } => Direction::S2C,
		}
	}

	pub fn packet_type(&self) -> PacketType {
		match self {
			AudioData::C2S { .. } | AudioData::S2C { .. } => PacketType::Voice,
			_ => PacketType::VoiceWhisper,
		}
	}

	pub fn flags(&self) -> Flags {
		match self {
			AudioData::C2SWhisperNew { .. } => Flags::NEWPROTOCOL,
			_ => Flags::empty(),
		}
	}
}

/// Builds a voice packet from an [`AudioData`] header.
pub fn audio_packet(data: &AudioData) -> OutPacket {
	let mut res = OutPacket::new_with_dir(data.direction(), data.flags(), data.packet_type());
	let content = res.data_mut();
	content.extend_from_slice(&data.id().to_be_bytes());
	match data {
		AudioData::C2S { codec, data, .. } => {
			content.push(codec.as_u8());
			content.extend_from_slice(data);
		}
		AudioData::C2SWhisper { codec, channels, clients, data, .. } => {
			content.push(codec.as_u8());
			content.push(channels.len() as u8);
			content.push(clients.len() as u8);
			for c in channels {
				content.extend_from_slice(&c.to_be_bytes());
			}
			for c in clients {
				content.extend_from_slice(&c.to_be_bytes());
			}
			content.extend_from_slice(data);
		}
		AudioData::C2SWhisperNew { codec, whisper_type, target, target_id, data, .. } => {
			content.push(codec.as_u8());
			content.push(*whisper_type);
			content.push(*target);
			content.extend_from_slice(&target_id.to_be_bytes());
			content.extend_from_slice(data);
		}
		AudioData::S2C { from, codec, data, .. } | AudioData::S2CWhisper { from, codec, data, .. } => {
			content.extend_from_slice(&from.to_be_bytes());
			content.push(codec.as_u8());
			content.extend_from_slice(data);
		}
	}
	res
}

// ---------------------------------------------------------------------------
// Compression and fragmentation
// ---------------------------------------------------------------------------

/// Decompresses a QuickLZ compressed command body.
pub fn decompress(data: &[u8], max_size: u32) -> Result<Vec<u8>> {
	quicklz::decompress(&mut Cursor::new(data), max_size).map_err(|e| Error::Decompress(e.to_string()))
}

/// Compresses and splits a command packet so every part fits into 500 bytes.
///
/// The compressed flag is set on the first part; the fragmented flag is set on the
/// first and last part. Every part keeps the original header.
pub fn compress_and_split(is_client: bool, packet: OutPacket) -> Vec<OutPacket> {
	let header_size = if is_client { C2S_HEADER_LEN } else { S2C_HEADER_LEN };
	let data = packet.content();
	let max_size = MAX_PACKET_SIZE - header_size;
	let compressed;
	let datas: Vec<Vec<u8>> = if data.len() > max_size {
		let cdata = quicklz::compress(data, CompressionLevel::Lvl1);
		let mut body: &[u8] = if cdata.len() > data.len() {
			compressed = false;
			data
		} else {
			compressed = true;
			&cdata
		};
		if body.len() <= max_size || packet.packet_type() == PacketType::VoiceWhisper {
			let mut v = vec![0; header_size + body.len()];
			v[header_size..].copy_from_slice(body);
			vec![v]
		} else {
			let count = (body.len() + max_size - 1) / max_size;
			let mut parts = Vec::with_capacity(count);
			while body.len() > max_size {
				let (first, last) = body.split_at(max_size);
				let mut v = vec![0; header_size + max_size];
				v[header_size..].copy_from_slice(first);
				parts.push(v);
				body = last;
			}
			let mut v = vec![0; header_size + body.len()];
			v[header_size..].copy_from_slice(body);
			parts.push(v);
			parts
		}
	} else {
		return vec![packet];
	};

	let len = datas.len();
	let fragmented = len > 1;
	let orig_header = packet.header_bytes().to_vec();
	let dir = packet.direction();
	let mut packets = Vec::with_capacity(len);
	for (i, mut d) in datas.into_iter().enumerate() {
		d[..header_size].copy_from_slice(&orig_header);
		let mut p = OutPacket::new_from_data(dir, d);
		if i == 0 && compressed {
			p.set_flags(p.flags() | Flags::COMPRESSED);
		}
		if fragmented && (i == 0 || i == len - 1) {
			p.set_flags(p.flags() | Flags::FRAGMENTED);
		}
		packets.push(p);
	}
	packets
}

/// Splits a large packet body into raw fragments without compression (for tests).
pub fn split_plain(is_client: bool, packet: OutPacket) -> Vec<OutPacket> {
	let header_size = if is_client { C2S_HEADER_LEN } else { S2C_HEADER_LEN };
	let max_size = MAX_PACKET_SIZE - header_size;
	let content = packet.content();
	if content.len() <= max_size {
		return vec![packet];
	}
	let orig_header = packet.header_bytes().to_vec();
	let dir = packet.direction();
	let parts: Vec<&[u8]> = content.chunks(max_size).collect();
	let len = parts.len();
	let mut out = Vec::with_capacity(len);
	for (i, part) in parts.into_iter().enumerate() {
		let mut d = vec![0; header_size + part.len()];
		d[..header_size].copy_from_slice(&orig_header);
		d[header_size..].copy_from_slice(part);
		let mut p = OutPacket::new_from_data(dir, d);
		if i == 0 || i == len - 1 {
			p.set_flags(p.flags() | Flags::FRAGMENTED);
		}
		out.push(p);
	}
	out
}

/// Decompresses if needed and returns the command bytes of a complete packet.
pub fn command_body(packet: &InPacket) -> Result<Vec<u8>> {
	let content = packet.content();
	if packet.flags().contains(Flags::COMPRESSED) {
		decompress(content, MAX_DECOMPRESSED_SIZE)
	} else {
		Ok(content.to_vec())
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn audio_roundtrip(dir: Direction, data: &AudioData) {
		let out = audio_packet(data);
		let inp = InPacket::try_new(dir, out.data()).unwrap();
		let parsed = inp.audio().unwrap();
		assert_eq!(&parsed, data);
	}

	#[test]
	fn audio_headers_roundtrip() {
		audio_roundtrip(
			Direction::C2S,
			&AudioData::C2S { codec: CodecType::OpusVoice, id: 0x1234, data: &[1, 2, 3] },
		);
		audio_roundtrip(
			Direction::C2S,
			&AudioData::C2SWhisper {
				codec: CodecType::OpusVoice,
				channels: vec![4, 5, 6],
				clients: vec![7, 8],
				id: 0x1234,
				data: &[1, 2, 3],
			},
		);
		audio_roundtrip(
			Direction::C2S,
			&AudioData::C2SWhisperNew {
				codec: CodecType::OpusMusic,
				whisper_type: 3,
				target: 4,
				target_id: 5,
				id: 0x1234,
				data: &[9, 9],
			},
		);
		audio_roundtrip(
			Direction::S2C,
			&AudioData::S2C { codec: CodecType::OpusVoice, id: 0x1234, from: 0x5678, data: &[4, 5] },
		);
		audio_roundtrip(
			Direction::S2C,
			&AudioData::S2CWhisper { codec: CodecType::OpusVoice, id: 1, from: 2, data: &[6] },
		);
	}

	#[test]
	fn command_packet_escapes_values() {
		let mut cmd = OutCommand::new(Direction::C2S, Flags::empty(), PacketType::Command, "sendtextmessage");
		cmd.write_arg("targetmode", &2);
		cmd.write_arg("msg", &"hello world|ok");
		cmd.write_arg("empty", &"");
		let text = String::from_utf8(cmd.0.content().to_vec()).unwrap();
		assert_eq!(text, "sendtextmessage targetmode=2 msg=hello\\sworld\\pok empty");
	}

	#[test]
	fn init_packets_roundtrip() {
		let p = c2s_init0(1234, 99, [1, 2, 3, 4]);
		let input = InPacket::try_new(Direction::C2S, p.data()).unwrap();
		match input.c2s_init().unwrap() {
			C2SInitData::Init0 { version, timestamp, random0 } => {
				assert_eq!(version, 1234);
				assert_eq!(timestamp, 99);
				assert_eq!(random0, &[1, 2, 3, 4]);
			}
			other => panic!("unexpected init: {other:?}"),
		}

		let p = c2s_init2(1234, &[7; 16], [8; 4]);
		let input = InPacket::try_new(Direction::C2S, p.data()).unwrap();
		assert!(matches!(input.c2s_init().unwrap(), C2SInitData::Init2 { .. }));

		let p = c2s_init4(1234, &[1; 64], &[2; 64], 5, &[3; 100], &[4; 64], &[5, 6], &[7, 8], "1.2.3.4");
		let input = InPacket::try_new(Direction::C2S, p.data()).unwrap();
		match input.c2s_init().unwrap() {
			C2SInitData::Init4 { level, command, .. } => {
				assert_eq!(level, 5);
				assert!(std::str::from_utf8(command).unwrap().starts_with("clientinitiv alpha="));
			}
			other => panic!("unexpected init: {other:?}"),
		}

		let p = s2c_init1(&[1; 16], [2; 4]);
		let input = InPacket::try_new(Direction::S2C, p.data()).unwrap();
		match input.s2c_init().unwrap() {
			S2CInitData::Init1 { random1, random0_r } => {
				assert_eq!(random1, &[1; 16]);
				assert_eq!(random0_r, &[2; 4]);
			}
			other => panic!("unexpected init: {other:?}"),
		}

		let p = s2c_init3(&[1; 64], &[2; 64], 9, &[3; 100]);
		let input = InPacket::try_new(Direction::S2C, p.data()).unwrap();
		match input.s2c_init().unwrap() {
			S2CInitData::Init3 { level, .. } => assert_eq!(level, 9),
			other => panic!("unexpected init: {other:?}"),
		}
	}

	#[test]
	fn ack_reads_the_acknowledged_id() {
		let p = ack_packet(Direction::S2C, PacketType::Command, 0x1234);
		let input = InPacket::try_new(Direction::S2C, p.data()).unwrap();
		assert_eq!(input.ack_packet().unwrap(), Some(0x1234));
	}

	#[test]
	fn large_command_is_compressed_and_split() {
		let mut cmd = OutCommand::new(Direction::C2S, Flags::empty(), PacketType::Command, "channellist");
		cmd.write_arg("big", &"abc ".repeat(400));
		let packet = cmd.into_packet();
		assert!(packet.content().len() > 480);
		let parts = compress_and_split(true, packet);
		assert!(!parts.is_empty());
		for part in &parts {
			assert!(part.data().len() <= MAX_PACKET_SIZE, "part is {} bytes", part.data().len());
		}
		let first = parts[0].as_in();
		if parts.len() > 1 {
			assert!(first.flags().contains(Flags::FRAGMENTED));
		}
		if first.flags().contains(Flags::COMPRESSED) {
			// Reassemble and decompress like the receiver does.
			let mut body = Vec::new();
			for part in &parts {
				let inp = InPacket::try_new(Direction::C2S, part.data()).unwrap();
				body.extend_from_slice(inp.content());
			}
			let decompressed = decompress(&body, MAX_DECOMPRESSED_SIZE).unwrap();
			assert!(String::from_utf8_lossy(&decompressed).starts_with("channellist big="));
		}
	}

	#[test]
	fn short_command_is_not_split() {
		let cmd = OutCommand::new(Direction::C2S, Flags::empty(), PacketType::Command, "version");
		let parts = compress_and_split(true, cmd.into_packet());
		assert_eq!(parts.len(), 1);
		assert!(!parts[0].flags().contains(Flags::COMPRESSED));
	}
}
