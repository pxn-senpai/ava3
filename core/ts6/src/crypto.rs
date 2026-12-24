//! Cryptography used by the TeamSpeak 6 client protocol.
//!
//! - Identity keys are P-256 keys stored in the TeamSpeak "tomcrypt" ASN.1 form.
//! - The handshake uses Ed25519 keys (Curve25519 points); the shared secret is the
//!   compressed product of the private scalar and the other side's public point.
//! - Packets are encrypted with AES-128-EAX. The key and nonce for a packet are derived
//!   from a shared 64-byte IV, the packet generation, type and id.

use std::cmp;
use std::fmt;

use base64::Engine as _;
use curve25519_dalek::constants;
use curve25519_dalek::edwards::{CompressedEdwardsY, EdwardsPoint};
use curve25519_dalek::scalar::Scalar;
use eax::aead::consts::{U16, U8};
use eax::{AeadInPlace, Eax, NewAead};
use elliptic_curve::sec1::{FromEncodedPoint, ToEncodedPoint};
use generic_array::GenericArray;
use num_bigint::{BigInt, Sign};
use p256::ecdsa::signature::{Signer, Verifier};
use sha1::Sha1;
use sha2::{Digest, Sha256, Sha512};
use simple_asn1::ASN1Block;

use crate::error::{Error, Result};
use crate::packets::{Direction, Flags, InPacket, OutPacket, PacketType};

/// Key and nonce used before the real handshake keys exist (the first ack packets).
const FAKE_KEY: [u8; 16] = *b"c:\\windows\\syste";
const FAKE_NONCE: [u8; 16] = *b"m\\firewall32.cpl";

/// XOR mask for identity keys stored in TeamSpeak's configuration format.
const IDENTITY_OBFUSCATION: [u8; 128] = *b"b9dfaa7bee6ac57ac7b65f1094a1c155e747327bc2fe5d51c512023fe54a280201004e90ad1daaae1075d53b7d571c30e063b5a62a4a017bb394833aa0983e6e";

fn b64_encode(bytes: &[u8]) -> String {
	base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn b64_decode(text: &str) -> Result<Vec<u8>> {
	base64::engine::general_purpose::STANDARD
		.decode(text)
		.map_err(|e| Error::Base64(e.to_string()))
}

/// Passwords in commands are sent as `base64(sha1(password))`.
pub fn encode_password(password: &[u8]) -> String {
	b64_encode(Sha1::digest(password).as_slice())
}

// ---------------------------------------------------------------------------
// P-256 identity keys
// ---------------------------------------------------------------------------

/// A public P-256 key (the public half of an identity).
#[derive(Clone, PartialEq, Eq)]
pub struct EccKeyPubP256(pub p256::PublicKey);

/// A private P-256 key (an identity).
#[derive(Clone)]
pub struct EccKeyPrivP256(pub p256::SecretKey);

impl fmt::Debug for EccKeyPubP256 {
	fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
		write!(f, "EccKeyPubP256({})", self.to_ts())
	}
}

impl fmt::Debug for EccKeyPrivP256 {
	fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
		write!(f, "EccKeyPrivP256({})", b64_encode(self.to_short().as_slice()))
	}
}

impl EccKeyPubP256 {
	/// Imports the public key from the uncompressed SEC1 bytes (65 bytes).
	pub fn from_short(data: &[u8]) -> Result<Self> {
		p256::PublicKey::from_sec1_bytes(data)
			.map(Self)
			.map_err(|_| Error::Key("could not parse the public key".into()))
	}

	/// Imports the base64 tomcrypt form the server and commands use.
	pub fn from_ts(data: &str) -> Result<Self> {
		Self::from_tomcrypt(&b64_decode(data)?)
	}

	/// Imports the ASN.1 DER public key form (tomcrypt).
	pub fn from_tomcrypt(data: &[u8]) -> Result<Self> {
		let blocks = simple_asn1::from_der(data).map_err(|e| Error::Key(e.to_string()))?;
		if blocks.len() != 1 {
			return Err(Error::Key("more than one ASN.1 block".into()));
		}
		let ASN1Block::Sequence(_, blocks) = &blocks[0] else {
			return Err(Error::Key("expected an ASN.1 sequence".into()));
		};
		let Some(ASN1Block::BitString(_, len, content)) = blocks.first() else {
			return Err(Error::Key("expected an ASN.1 bit string".into()));
		};
		if *len != 1 || content.first().is_some_and(|b| b & 0x80 != 0) {
			return Err(Error::Key("expected a public key".into()));
		}
		let (Some(ASN1Block::Integer(_, x)), Some(ASN1Block::Integer(_, y))) =
			(blocks.get(2), blocks.get(3))
		else {
			return Err(Error::Key("public key coordinates missing".into()));
		};
		let x_bytes = x.to_bytes_be().1;
		let y_bytes = y.to_bytes_be().1;
		if x_bytes.len() != 32 || y_bytes.len() != 32 {
			return Err(Error::Key("wrong public key length".into()));
		}
		let enc_point = p256::EncodedPoint::from_affine_coordinates(
			GenericArray::from_slice(&x_bytes),
			GenericArray::from_slice(&y_bytes),
			false,
		);
		p256::PublicKey::from_encoded_point(&enc_point)
			.map(Self)
			.ok_or_else(|| Error::Key("could not parse the public key".into()))
	}

	/// Encodes the key as a base64 tomcrypt ASN.1 object.
	pub fn to_ts(&self) -> String {
		b64_encode(&self.to_tomcrypt())
	}

	pub fn to_tomcrypt(&self) -> Vec<u8> {
		let enc_point = self.0.as_affine().to_encoded_point(false);
		let x = BigInt::from_bytes_be(Sign::Plus, enc_point.x().unwrap());
		let y = BigInt::from_bytes_be(Sign::Plus, enc_point.y().unwrap());
		simple_asn1::to_der(&ASN1Block::Sequence(
			0,
			vec![
				ASN1Block::BitString(0, 1, vec![0]),
				ASN1Block::Integer(0, 32.into()),
				ASN1Block::Integer(0, x),
				ASN1Block::Integer(0, y),
			],
		))
		.unwrap()
	}

	/// The uncompressed SEC1 bytes of the key.
	pub fn to_short(&self) -> Vec<u8> {
		self.0.as_affine().to_encoded_point(false).as_bytes().to_vec()
	}

	/// The unique id of the key: `base64(sha1(ts_encoded_key))`.
	pub fn get_uid_no_base64(&self) -> Vec<u8> {
		Sha1::digest(self.to_ts().as_bytes()).as_slice().to_vec()
	}

	pub fn get_uid(&self) -> String {
		b64_encode(&self.get_uid_no_base64())
	}

	/// Verifies a DER ECDSA signature.
	pub fn verify(&self, data: &[u8], signature: &[u8]) -> Result<()> {
		let sig = p256::ecdsa::Signature::from_der(signature).map_err(|_| Error::WrongSignature)?;
		let key = p256::ecdsa::VerifyingKey::from(&self.0);
		key.verify(data, &sig).map_err(|_| Error::WrongSignature)
	}
}

impl EccKeyPrivP256 {
	/// Creates a fresh random identity key.
	pub fn create() -> Self {
		Self(p256::SecretKey::random(&mut rand::thread_rng()))
	}

	/// Imports a key from any known form: base64 text, tomcrypt DER, short bytes.
	pub fn import(data: &[u8]) -> Result<Self> {
		if data.is_empty() {
			return Err(Error::Key("empty key data".into()));
		}
		if let Ok(s) = std::str::from_utf8(data) {
			if let Ok(r) = Self::import_str(s) {
				return Ok(r);
			}
		}
		if let Ok(r) = Self::from_tomcrypt(data) {
			return Ok(r);
		}
		Self::from_short(data)
	}

	/// Imports base64 text, either plain tomcrypt or obfuscated.
	pub fn import_str(s: &str) -> Result<Self> {
		if let Ok(decoded) = b64_decode(s) {
			if let Ok(r) = Self::import(&decoded) {
				return Ok(r);
			}
		}
		Self::from_ts_obfuscated(s)
	}

	/// Imports a 32-byte private key.
	pub fn from_short(data: &[u8]) -> Result<Self> {
		if data.len() != 32 {
			return Err(Error::Key("a private key is 32 bytes".into()));
		}
		let bytes = p256::FieldBytes::clone_from_slice(data);
		p256::SecretKey::from_bytes(&bytes)
			.map(Self)
			.map_err(|_| Error::Key("could not parse the private key".into()))
	}

	pub fn to_short(&self) -> generic_array::GenericArray<u8, p256::elliptic_curve::consts::U32> {
		self.0.to_bytes()
	}

	/// Imports a base64 tomcrypt private key.
	pub fn from_ts(data: &str) -> Result<Self> {
		Self::from_tomcrypt(&b64_decode(data)?)
	}

	/// Imports the key form used in TeamSpeak config files:
	/// `base64(xor(obfuscation) of the tomcrypt key)`, with the first 20 bytes xored
	/// with the SHA1 of the rest.
	pub fn from_ts_obfuscated(data: &str) -> Result<Self> {
		let mut data = b64_decode(data)?;
		if data.len() < 20 {
			return Err(Error::Key("not an obfuscated key".into()));
		}
		let pos = data[20..].iter().position(|b| *b == b'\0').unwrap_or(data.len() - 20);
		let hash = Sha1::digest(&data[20..20 + pos]);
		for i in 0..20 {
			data[i] ^= hash[i];
		}
		for i in 0..cmp::min(data.len(), 100) {
			data[i] ^= IDENTITY_OBFUSCATION[i];
		}
		Self::from_ts(std::str::from_utf8(&data).map_err(|_| Error::Utf8)?)
	}

	/// Decodes a private key from the ASN.1 DER object (tomcrypt).
	pub fn from_tomcrypt(data: &[u8]) -> Result<Self> {
		let blocks = simple_asn1::from_der(data).map_err(|e| Error::Key(e.to_string()))?;
		if blocks.len() != 1 {
			return Err(Error::Key("more than one ASN.1 block".into()));
		}
		let ASN1Block::Sequence(_, blocks) = &blocks[0] else {
			return Err(Error::Key("expected an ASN.1 sequence".into()));
		};
		let Some(ASN1Block::BitString(_, len, content)) = blocks.first() else {
			return Err(Error::Key("expected an ASN.1 bit string".into()));
		};
		if (*len != 1 && *len != 2) || content.first().map_or(true, |b| b & 0x80 == 0) {
			return Err(Error::Key("no private key in the ASN.1 block".into()));
		}
		let key_block = if *len == 1 { blocks.get(4) } else { blocks.get(2) };
		match key_block {
			Some(ASN1Block::Integer(_, i)) => Self::from_short(&i.to_bytes_be().1),
			_ => Err(Error::Key("no private key in the ASN.1 block".into())),
		}
	}

	/// Encodes the key as a base64 tomcrypt ASN.1 object.
	pub fn to_ts(&self) -> String {
		b64_encode(&self.to_tomcrypt())
	}

	/// Encodes the key in the obfuscated TeamSpeak config format.
	pub fn to_ts_obfuscated(&self) -> String {
		let mut data = self.to_ts().into_bytes();
		for i in 0..cmp::min(data.len(), 100) {
			data[i] ^= IDENTITY_OBFUSCATION[i];
		}
		let pos = data[20..].iter().position(|b| *b == b'\0').unwrap_or(data.len() - 20);
		let hash = Sha1::digest(&data[20..20 + pos]);
		for i in 0..20 {
			data[i] ^= hash[i];
		}
		b64_encode(&data)
	}

	pub fn to_tomcrypt(&self) -> Vec<u8> {
		let enc_point = self.0.public_key().as_affine().to_encoded_point(false);
		let x = BigInt::from_bytes_be(Sign::Plus, enc_point.x().unwrap());
		let y = BigInt::from_bytes_be(Sign::Plus, enc_point.y().unwrap());
		let priv_key = BigInt::from_bytes_be(Sign::Plus, &self.0.to_bytes());
		simple_asn1::to_der(&ASN1Block::Sequence(
			0,
			vec![
				ASN1Block::BitString(0, 1, vec![0x80]),
				ASN1Block::Integer(0, 32.into()),
				ASN1Block::Integer(0, x),
				ASN1Block::Integer(0, y),
				ASN1Block::Integer(0, priv_key),
			],
		))
		.unwrap()
	}

	/// Signs `data` and returns the signature in DER form.
	pub fn sign(&self, data: &[u8]) -> Vec<u8> {
		let key = p256::ecdsa::SigningKey::from(self.0.clone());
		key.sign(data).to_der().as_bytes().to_vec()
	}

	pub fn to_pub(&self) -> EccKeyPubP256 {
		EccKeyPubP256(self.0.public_key())
	}
}

// ---------------------------------------------------------------------------
// Ed25519 handshake keys
// ---------------------------------------------------------------------------

/// A public Ed25519 key (a point on Curve25519).
#[derive(Clone)]
pub struct EccKeyPubEd25519(pub CompressedEdwardsY);

/// A private Ed25519 key (a scalar).
#[derive(Clone)]
pub struct EccKeyPrivEd25519(pub Scalar);

impl fmt::Debug for EccKeyPubEd25519 {
	fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
		write!(f, "EccKeyPubEd25519({})", self.to_base64())
	}
}

impl fmt::Debug for EccKeyPrivEd25519 {
	fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
		write!(f, "EccKeyPrivEd25519({})", self.to_base64())
	}
}

impl EccKeyPubEd25519 {
	pub fn from_bytes(data: [u8; 32]) -> Self {
		Self(CompressedEdwardsY(data))
	}

	pub fn from_base64(data: &str) -> Result<Self> {
		let decoded = b64_decode(data)?;
		if decoded.len() != 32 {
			return Err(Error::Key("an Ed25519 public key is 32 bytes".into()));
		}
		Ok(Self::from_bytes(decoded[..32].try_into().unwrap()))
	}

	pub fn to_base64(&self) -> String {
		b64_encode(&self.0 .0)
	}

	/// Decompresses the point. `None` if the bytes are not a valid curve point.
	pub fn as_point(&self) -> Option<EdwardsPoint> {
		self.0.decompress()
	}
}

impl EccKeyPrivEd25519 {
	/// A random scalar.
	pub fn create() -> Self {
		use rand::RngCore;
		let mut bytes = [0u8; 32];
		rand::thread_rng().fill_bytes(&mut bytes);
		Self(Scalar::from_bytes_mod_order(bytes))
	}

	pub fn from_base64(data: &str) -> Result<Self> {
		let decoded = b64_decode(data)?;
		if decoded.len() != 32 {
			return Err(Error::Key("an Ed25519 private key is 32 bytes".into()));
		}
		Ok(Self::from_bytes(decoded[..32].try_into().unwrap()))
	}

	pub fn from_bytes(data: [u8; 32]) -> Self {
		Self(Scalar::from_bytes_mod_order(data))
	}

	pub fn to_base64(&self) -> String {
		b64_encode(self.0.as_bytes())
	}

	/// The compressed shared point with the other side's public point.
	pub fn create_shared_secret(&self, pub_key: &EdwardsPoint) -> [u8; 32] {
		(pub_key * self.0).compress().0
	}

	pub fn to_pub(&self) -> EccKeyPubEd25519 {
		Self::from_point(&(&constants::ED25519_BASEPOINT_TABLE * &self.0))
	}

	/// The public point of this key.
	pub fn to_point(&self) -> EdwardsPoint {
		&constants::ED25519_BASEPOINT_TABLE * &self.0
	}

	pub fn from_point(point: &EdwardsPoint) -> EccKeyPubEd25519 {
		EccKeyPubEd25519(point.compress())
	}
}

/// Computes the shared IV and the unencrypted-packet MAC from both sides' random
/// strings and the two handshake keys.
pub fn compute_iv_mac(
	alpha: &[u8; 10], beta: &[u8; 54], our_key: &EccKeyPrivEd25519, other_key: &EdwardsPoint,
) -> ([u8; 64], [u8; 8]) {
	let shared_secret = our_key.create_shared_secret(other_key);
	let mut shared_iv = [0u8; 64];
	shared_iv.copy_from_slice(&Sha512::digest(&shared_secret[..]));
	for i in 0..10 {
		shared_iv[i] ^= alpha[i];
	}
	for i in 0..54 {
		shared_iv[i + 10] ^= beta[i];
	}
	let mut shared_mac = [0u8; 8];
	shared_mac.copy_from_slice(&Sha1::digest(&shared_iv[..])[..8]);
	(shared_iv, shared_mac)
}

// ---------------------------------------------------------------------------
// Hash cash (identity security level)
// ---------------------------------------------------------------------------

/// How many leading zero bits `sha1(omega + counter)` has.
#[inline]
pub fn hash_cash_level(omega: &str, offset: u64) -> u8 {
	let data = Sha1::digest(format!("{omega}{offset}").as_bytes());
	let mut res = 0u8;
	for &d in data.as_slice() {
		if d == 0 {
			res = res.saturating_add(8);
		} else {
			res = res.saturating_add(d.trailing_zeros() as u8);
			break;
		}
	}
	res
}

/// Finds a counter whose hash cash level reaches `target`.
pub fn hash_cash(omega: &str, target: u8) -> u64 {
	let mut offset = 0u64;
	while offset < u64::MAX && hash_cash_level(omega, offset) < target {
		offset += 1;
	}
	offset
}

// ---------------------------------------------------------------------------
// Packet encryption
// ---------------------------------------------------------------------------

/// Cached key and nonce for one packet type and direction at a generation.
#[derive(Debug, Clone)]
pub struct CachedKey {
	pub generation_id: u32,
	pub key: GenericArray<u8, U16>,
	pub nonce: GenericArray<u8, U16>,
}

impl Default for CachedKey {
	fn default() -> Self {
		Self {
			generation_id: u32::MAX,
			key: [0u8; 16].into(),
			nonce: [0u8; 16].into(),
		}
	}
}

/// Packet types that must always be encrypted.
pub fn must_encrypt(p_type: PacketType) -> bool {
	matches!(p_type, PacketType::Command | PacketType::CommandLow)
}

/// Whether a packet of this type is encrypted on the wire.
pub fn should_encrypt(p_type: PacketType, voice_encryption: bool) -> bool {
	must_encrypt(p_type)
		|| matches!(p_type, PacketType::Ack | PacketType::AckLow)
		|| (voice_encryption && p_type.is_voice())
}

/// Derives the 16-byte key and 16-byte nonce for one packet.
fn key_and_nonce(
	p_type: PacketType, has_client_id: bool, p_id: u16, generation_id: u32, iv: &[u8; 64],
	cache: &mut [[CachedKey; 2]; 8],
) -> (GenericArray<u8, U16>, GenericArray<u8, U16>) {
	let slot = &mut cache[p_type.index()][usize::from(has_client_id)];
	if slot.generation_id != generation_id {
		let mut temp = [0u8; 70];
		temp[0] = if has_client_id { 0x31 } else { 0x30 };
		temp[1] = p_type.as_u8();
		temp[2..6].copy_from_slice(&generation_id.to_be_bytes());
		temp[6..].copy_from_slice(iv);
		let keynonce = Sha256::digest(&temp[..]);
		slot.generation_id = generation_id;
		slot.key.copy_from_slice(&keynonce[..16]);
		slot.nonce.copy_from_slice(&keynonce[16..]);
	}
	let mut key = slot.key;
	let nonce = slot.nonce;
	key[0] ^= (p_id >> 8) as u8;
	key[1] ^= (p_id & 0xff) as u8;
	(key, nonce)
}

fn encrypt_with_key_nonce(
	packet: &mut OutPacket, key: &GenericArray<u8, U16>, nonce: &GenericArray<u8, U16>,
) -> Result<()> {
	let meta = packet.header_meta().to_vec();
	let cipher = Eax::<aes::Aes128, U8>::new(key);
	let mac = cipher
		.encrypt_in_place_detached(nonce, &meta, packet.content_mut())
		.map_err(|_| Error::Encrypt)?;
	packet.mac_mut().copy_from_slice(mac.as_slice());
	Ok(())
}

fn decrypt_with_key_nonce(
	packet: &InPacket, key: &GenericArray<u8, U16>, nonce: &GenericArray<u8, U16>,
) -> Result<Vec<u8>> {
	let meta = packet.get_meta();
	let mut content = packet.content().to_vec();
	let cipher = Eax::<aes::Aes128, U8>::new(key);
	let tag = GenericArray::clone_from_slice(packet.mac());
	cipher
		.decrypt_in_place_detached(nonce, meta, &mut content, &tag)
		.map(|()| content)
		.map_err(|_| Error::WrongMac { packet_id: packet.packet_id() })
}

/// Encrypts a client -> server packet for the handshake phase with the fixed fake key.
pub fn encrypt_fake(packet: &mut OutPacket) -> Result<()> {
	encrypt_with_key_nonce(packet, &FAKE_KEY.into(), &FAKE_NONCE.into())
}

/// Decrypts a client -> server packet that used the fixed fake key.
pub fn decrypt_fake(packet: &InPacket) -> Result<Vec<u8>> {
	decrypt_with_key_nonce(packet, &FAKE_KEY.into(), &FAKE_NONCE.into())
}

/// Encrypts a packet with the connection's shared IV.
pub fn encrypt(
	packet: &mut OutPacket, generation_id: u32, iv: &[u8; 64], cache: &mut [[CachedKey; 2]; 8],
) -> Result<()> {
	let (key, nonce) = key_and_nonce(
		packet.packet_type(),
		packet.direction() == Direction::C2S,
		packet.packet_id(),
		generation_id,
		iv,
		cache,
	);
	encrypt_with_key_nonce(packet, &key, &nonce)
}

/// Decrypts a received packet with the connection's shared IV.
pub fn decrypt(
	packet: &InPacket, generation_id: u32, iv: &[u8; 64], cache: &mut [[CachedKey; 2]; 8],
) -> Result<Vec<u8>> {
	let (key, nonce) = key_and_nonce(
		packet.packet_type(),
		packet.client_id().is_some(),
		packet.packet_id(),
		generation_id,
		iv,
		cache,
	);
	decrypt_with_key_nonce(packet, &key, &nonce)
}

/// A fresh empty key cache for one connection.
pub fn new_key_cache() -> [[CachedKey; 2]; 8] {
	Default::default()
}

/// Sets the unencrypted-packet MAC (SHA1 of the shared IV, first 8 bytes).
pub fn set_unencrypted_mac(packet: &mut OutPacket, shared_mac: &[u8; 8]) {
	packet.set_flags(packet.flags() | Flags::UNENCRYPTED);
	packet.mac_mut().copy_from_slice(shared_mac);
}

#[cfg(test)]
mod tests {
	use super::*;

	// Test vectors from the public tsproto test suite (same wire format).
	const TEST_PRIV_KEY: &str = "MG8DAgeAAgEgAiEA6rtKxDn/o/Bo50rNtAE5Ph3h2RKLHQ0gbFkvm2yA79kCIQCrfzAZts/vHP+3MOetKLjNnpZXt4c6U3UB4gWLKR4H9AIgYTyJofmztcTBjq3KZcDdxu+G4RPVwE5vg8VaN2jbQao=";
	const TEST_UID: &str = "test/9PZ9vww/Bpf5vJxtJhpz80=";

	#[test]
	fn fake_key_encrypts_like_the_original_client() {
		let mut packet = crate::packets::ack_packet(Direction::C2S, PacketType::Command, 0);
		// ack_packet gives 0 bytes of content for id 0; the vector has no content either.
		packet.set_packet_type(PacketType::Ack);
		encrypt_fake(&mut packet).unwrap();
		let expected: &[u8] =
			&[0xa4, 0x7b, 0x47, 0x94, 0xdb, 0xa9, 0x6a, 0xc5, 0, 0, 0, 0, 0x6, 0xfe, 0x18];
		assert_eq!(expected, packet.data());
	}

	#[test]
	fn packet_encrypt_decrypt_roundtrip() {
		let iv = [7u8; 64];
		let mut cache = new_key_cache();
		let mut packet = OutPacket::new_with_dir(Direction::C2S, Flags::empty(), PacketType::Command);
		packet.set_packet_id(5);
		packet.set_client_id(42);
		packet.data_mut().extend_from_slice(b"version");
		encrypt(&mut packet, 0, &iv, &mut cache).unwrap();
		assert_ne!(packet.mac(), &[0u8; 8]);
		let input = InPacket::try_new(Direction::C2S, packet.data()).unwrap();
		let plain = decrypt(&input, 0, &iv, &mut new_key_cache()).unwrap();
		assert_eq!(&plain, b"version");
	}

	#[test]
	fn wrong_mac_is_rejected() {
		let iv = [1u8; 64];
		let mut cache = new_key_cache();
		let mut packet = OutPacket::new_with_dir(Direction::S2C, Flags::empty(), PacketType::Command);
		packet.set_packet_id(9);
		packet.data_mut().extend_from_slice(b"initserver name=x");
		encrypt(&mut packet, 0, &iv, &mut cache).unwrap();
		let mut data = packet.into_vec();
		data[0] ^= 0xff;
		let input = InPacket::try_new(Direction::S2C, &data).unwrap();
		assert!(matches!(decrypt(&input, 0, &iv, &mut new_key_cache()), Err(Error::WrongMac { .. })));
	}

	#[test]
	fn identity_key_parses_and_keeps_the_uid() {
		let key = EccKeyPrivP256::from_ts(TEST_PRIV_KEY).unwrap();
		assert_eq!(key.to_pub().get_uid(), TEST_UID);
	}

	#[test]
	fn identity_key_can_be_obfuscated() {
		let key = EccKeyPrivP256::from_ts(TEST_PRIV_KEY).unwrap();
		let obf = key.to_ts_obfuscated();
		let key2 = EccKeyPrivP256::from_ts_obfuscated(&obf).unwrap();
		assert_eq!(key.to_short().as_slice(), key2.to_short().as_slice());
	}

	#[test]
	fn short_private_key_roundtrips() {
		let key = EccKeyPrivP256::from_ts(TEST_PRIV_KEY).unwrap();
		let short = key.to_short();
		let key2 = EccKeyPrivP256::from_short(short.as_slice()).unwrap();
		assert_eq!(short.as_slice(), key2.to_short().as_slice());
	}

	#[test]
	fn ts6_p256_ecdh_matches_on_both_sides() {
		let a = EccKeyPrivP256::create();
		let b = EccKeyPrivP256::create();
		let sa = elliptic_curve::ecdh::diffie_hellman(a.0.secret_scalar(), b.to_pub().0.as_affine());
		let sb = elliptic_curve::ecdh::diffie_hellman(b.0.secret_scalar(), a.to_pub().0.as_affine());
		assert_eq!(sa.as_bytes(), sb.as_bytes());
	}

	#[test]
	fn ed25519_shared_secret_matches() {
		let a = EccKeyPrivEd25519::create();
		let b = EccKeyPrivEd25519::create();
		let sa = a.create_shared_secret(&b.to_pub().as_point().unwrap());
		let sb = b.create_shared_secret(&a.to_pub().as_point().unwrap());
		assert_eq!(sa, sb);
	}

	#[test]
	fn hash_cash_finds_a_level() {
		let omega = "test-omega";
		let offset = hash_cash(omega, 8);
		assert!(hash_cash_level(omega, offset) >= 8);
		assert!(hash_cash_level(omega, offset.saturating_sub(1)) < 8 || offset == 0);
	}

	#[test]
	fn passwords_are_base64_sha1() {
		assert_eq!(encode_password(b"hello"), "qvTGHdzF6KLavt4PO0gs2a6pQ00=");
	}
}
