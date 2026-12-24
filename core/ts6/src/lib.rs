//! ava-ts6: Ava's own implementation of the TeamSpeak 6 client protocol.
//!
//! The protocol was worked out from the official TeamSpeak 6 beta server (6.0.0-beta15.1)
//! and from observations of its traffic. Nothing here uses a TeamSpeak client library.
//!
//! Layout:
//! - [`packets`]: the UDP packet header, packet types, init packets, audio packet headers.
//! - [`command`]: the text command format (`cmd key=value key2=value2|next`).
//! - [`crypto`]: key derivation, EAX encryption, hashing, identity keys.
//! - [`identity`]: the per-user key and its hash-cash counter.
//! - [`license`]: server license blocks and their public key.
//! - [`connection`]: UDP transport, packet codec, acks, resends and reassembly.
//! - [`client`]: the handshake and the command channel.

pub mod client;
pub mod command;
pub mod connection;
pub mod crypto;
pub mod error;
pub mod identity;
pub mod license;
pub mod packets;

pub use error::{Error, Result};

/// Largest UDP packet we send (the server accepts up to the Ethernet MTU).
pub const MAX_UDP_PACKET_LENGTH: usize = 1500;
/// Largest command packet before it has to be compressed or split.
pub const MAX_PACKET_SIZE: usize = 500;
/// Largest decompressed command after reassembly.
pub const MAX_DECOMPRESSED_SIZE: u32 = 2 * 1024 * 1024;
/// Largest reassembled command before decompression (40 KiB).
pub const MAX_FRAGMENTS_LENGTH: usize = 40960;
