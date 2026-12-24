//! Server license blocks.
//!
//! The server proves who it is with a chain of signed license blocks. The last
//! block holds an Ed25519 key that is combined with the keys of all parent
//! blocks, starting at the TeamSpeak root key. The result is the server's
//! ephemeral handshake key.

use curve25519_dalek::edwards::EdwardsPoint;
use curve25519_dalek::scalar::Scalar;
use sha2::{Digest, Sha512};

use crate::crypto::EccKeyPubEd25519;
use crate::error::{Error, Result};

/// The root key of the TeamSpeak license system.
pub const ROOT_KEY: [u8; 32] = [
	0xcd, 0x0d, 0xe2, 0xae, 0xd4, 0x63, 0x45, 0x50, 0x9a, 0x7e, 0x3c, 0xfd, 0x8f, 0x68, 0xb3, 0xdc,
	0x75, 0x55, 0xb2, 0x9d, 0xcc, 0xec, 0x73, 0xcd, 0x18, 0x75, 0x0f, 0x99, 0x38, 0x12, 0x40, 0x8a,
];

const MIN_LEN: usize = 42;
const MAX_BLOCKS: usize = 8;

/// One parsed license block.
#[derive(Clone, Debug)]
pub struct License {
	/// Public Ed25519 key of this block (32 bytes).
	pub key: [u8; 32],
	/// First 32 bytes of SHA-512 over the block (without the version byte).
	pub hash: [u8; 32],
	/// Block type: 0 intermediate, 2 server, 8 TS5/TS6 server, 32 ephemeral.
	pub kind: u8,
}

fn bad(msg: &str) -> Error {
	Error::License(msg.to_owned())
}

impl License {
	/// Parses one block and returns it with its length in bytes.
	pub fn parse(data: &[u8]) -> Result<(Self, usize)> {
		if data.len() < MIN_LEN {
			return Err(bad("license block is too short"));
		}
		if data[0] != 0 {
			return Err(bad("license block must start with the key kind 0"));
		}
		let mut key = [0u8; 32];
		key.copy_from_slice(&data[1..33]);
		let kind = data[33];

		let extra_len = match kind {
			// Intermediate: 4 bytes data, then a null-terminated issuer string.
			0 => {
				if data.len() < 47 {
					return Err(bad("intermediate license is too short"));
				}
				let len = data[46..]
					.iter()
					.position(|&b| b == 0)
					.ok_or_else(|| bad("issuer string is not terminated"))?;
				len + 5
			}
			// Server: 1 byte license type, 4 bytes data, null-terminated issuer.
			2 => {
				if data.len() < 48 {
					return Err(bad("server license is too short"));
				}
				let len = data[47..]
					.iter()
					.position(|&b| b == 0)
					.ok_or_else(|| bad("issuer string is not terminated"))?;
				len + 6
			}
			// Ephemeral key: no extra data.
			32 => 0,
			// TS5/TS6 server block: 1 byte license type, 1 byte property count,
			// then each property as 1 length byte followed by that many bytes.
			8 => {
				if data.len() < 44 {
					return Err(bad("server license is too short"));
				}
				let count = data[43] as usize;
				let mut pos = 44usize;
				for _ in 0..count {
					if pos >= data.len() {
						return Err(bad("server license property is too short"));
					}
					let plen = data[pos] as usize;
					pos += 1;
					if pos + plen > data.len() {
						return Err(bad("server license property is too short"));
					}
					pos += plen;
				}
				pos - MIN_LEN
			}
			other => return Err(bad(&format!("unknown license block type {other}"))),
		};

		let all_len = MIN_LEN + extra_len;
		if data.len() < all_len {
			return Err(bad("license block is too short for its type"));
		}
		let digest = Sha512::digest(&data[1..all_len]);
		let mut hash = [0u8; 32];
		hash.copy_from_slice(&digest[..32]);
		Ok((Self { key, hash, kind }, all_len))
	}

	/// The scalar made from this block's hash (clamped like an Ed25519 secret key).
	fn hash_key(&self) -> Scalar {
		let mut h = self.hash;
		h[0] &= 248;
		h[31] &= 63;
		h[31] |= 64;
		Scalar::from_bytes_mod_order(h)
	}

	/// Derives this block's public key from the parent key.
	pub fn derive_public_key(&self, parent: &EdwardsPoint) -> Result<EdwardsPoint> {
		let point = EccKeyPubEd25519::from_bytes(self.key)
			.as_point()
			.ok_or_else(|| bad("license contains an invalid public key"))?;
		Ok(point * self.hash_key() + parent)
	}
}

/// Verifies the license chain and returns the server's ephemeral public key.
pub fn derive_public_key(data: &[u8], root: &[u8; 32]) -> Result<EdwardsPoint> {
	if data.is_empty() {
		return Err(bad("license is empty"));
	}
	if data[0] != 0 && data[0] != 1 {
		return Err(bad("unsupported license version"));
	}
	let mut rest = &data[1..];
	let mut key = EccKeyPubEd25519::from_bytes(*root)
		.as_point()
		.ok_or_else(|| bad("invalid root key"))?;
	let mut blocks = 0usize;
	while !rest.is_empty() {
		if blocks >= MAX_BLOCKS {
			return Err(bad("too many license blocks"));
		}
		let (license, len) = License::parse(rest)?;
		key = license.derive_public_key(&key)?;
		rest = &rest[len..];
		blocks += 1;
	}
	if blocks == 0 {
		return Err(bad("license has no blocks"));
	}
	Ok(key)
}

#[cfg(test)]
mod tests {
	use super::*;
	use base64::Engine as _;

	#[test]
	fn standard_ts3_license_derives_the_expected_key() {
		let data = base64::engine::general_purpose::STANDARD
			.decode(
				"AQA1hUFJiiSs0wFXkYuPUJVcDa6XCrZTcsvkB0Ffzz4CmwIITRXgCqeTYAcAAAAgQW5vbnltb3VzAAC4R+5mos+UQ/KCbkpQLMI5WRp4wkQu8e5PZY4zU+/FlyAJwaE8CcJJ/A==",
			)
			.unwrap();
		let key = derive_public_key(&data, &ROOT_KEY).unwrap().compress().0;
		let expected = [
			0x40, 0xe9, 0x50, 0xc4, 0x61, 0xba, 0x18, 0x3a, 0x1e, 0xb7, 0xcb, 0xb1, 0x9a, 0xc3,
			0xd8, 0xd9, 0xc4, 0xd5, 0x24, 0xdb, 0x38, 0xf7, 0x2d, 0x3d, 0x66, 0x75, 0x77, 0x2a,
			0xc5, 0x9c, 0xc5, 0xc6,
		];
		assert_eq!(key, expected);
	}

	#[test]
	fn empty_or_short_licenses_are_rejected() {
		assert!(derive_public_key(&[], &ROOT_KEY).is_err());
		assert!(derive_public_key(&[1, 0, 1, 2], &ROOT_KEY).is_err());
		assert!(derive_public_key(&[0xcd; 60], &ROOT_KEY).is_err());
	}
}
