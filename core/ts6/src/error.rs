use thiserror::Error;

#[derive(Debug, Error)]
pub enum Error {
	#[error("packet too short: {0} bytes")]
	PacketTooShort(usize),
	#[error("unknown packet type {0}")]
	UnknownPacketType(u8),
	#[error("unknown codec {0}")]
	UnknownCodec(u8),
	#[error("invalid init step {0}")]
	InvalidInitStep(u8),
	#[error("wrong packet type for this operation")]
	WrongPacketType,
	#[error("wrong direction for this operation")]
	WrongDirection,
	#[error("packet content too short: {0} bytes")]
	ContentTooShort(usize),
	#[error("init packet has the wrong mac")]
	WrongInitMac,
	#[error("invalid key: {0}")]
	Key(String),
	#[error("wrong mac for packet id {packet_id}")]
	WrongMac { packet_id: u16 },
	#[error("could not encrypt packet")]
	Encrypt,
	#[error("could not decompress packet: {0}")]
	Decompress(String),
	#[error("invalid base64: {0}")]
	Base64(String),
	#[error("invalid utf8")]
	Utf8,
	#[error("no counter block in the identity string")]
	NoCounterBlock,
	#[error("wrong signature")]
	WrongSignature,
	#[error("value does not fit: {0}")]
	TooLarge(&'static str),
	#[error("license error: {0}")]
	License(String),
	#[error("protocol error: {0}")]
	Protocol(String),
	#[error("network error: {0}")]
	Network(String),
	#[error("timeout: {0}")]
	Timeout(&'static str),
}

pub type Result<T> = std::result::Result<T, Error>;
