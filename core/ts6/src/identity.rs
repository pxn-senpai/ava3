//! A user identity: one P-256 key plus the hash-cash counter that sets the
//! "security level" the server shows next to the name.
//!
//! The JSON form is `{ "key": "<base64 of the short key>", "counter": N, "max_counter": M }`,
//! so identity files made by older builds keep working.

use base64::Engine as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::crypto::{self, EccKeyPrivP256};
use crate::error::{Error, Result};

/// One user's private key and its hash-cash counter.
#[derive(Clone)]
pub struct Identity {
	key: EccKeyPrivP256,
	counter: u64,
	/// The largest counter tried so far; always at least `counter`.
	max_counter: u64,
}

impl std::fmt::Debug for Identity {
	fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
		write!(f, "Identity(counter: {}, level: {})", self.counter, self.level())
	}
}

fn b64(bytes: &[u8]) -> String {
	base64::engine::general_purpose::STANDARD.encode(bytes)
}

#[derive(Serialize, Deserialize)]
struct IdentityRepr {
	key: String,
	counter: u64,
	max_counter: u64,
}

impl Serialize for Identity {
	fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
		IdentityRepr {
			key: b64(self.key.to_short().as_slice()),
			counter: self.counter,
			max_counter: self.max_counter,
		}
		.serialize(s)
	}
}

impl<'de> Deserialize<'de> for Identity {
	fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
		let repr = IdentityRepr::deserialize(d)?;
		let bytes = base64::engine::general_purpose::STANDARD
			.decode(&repr.key)
			.map_err(|e| serde::de::Error::custom(e.to_string()))?;
		let key = EccKeyPrivP256::from_short(&bytes).map_err(serde::de::Error::custom)?;
		Ok(Self::new_with_max_counter(key, repr.counter, repr.max_counter))
	}
}

impl Identity {
	/// Makes a new key and finds a counter for security level 8.
	pub fn create() -> Self {
		let mut res = Self::new(EccKeyPrivP256::create(), 0);
		res.upgrade_level(8);
		res
	}

	pub fn new(key: EccKeyPrivP256, counter: u64) -> Self {
		Self::new_with_max_counter(key, counter, counter)
	}

	pub fn new_with_max_counter(key: EccKeyPrivP256, counter: u64, max_counter: u64) -> Self {
		Self { key, counter, max_counter }
	}

	/// Reads the TeamSpeak identity string: `<counter>V<key>` or a plain key.
	pub fn from_teamspeak_string(text: &str) -> Result<Self> {
		if let Some(sep) = text.find('V') {
			if let Ok(counter) = text[..sep].parse::<u64>() {
				let key = EccKeyPrivP256::import_str(&text[sep + 1..])?;
				return Ok(Self::new(key, counter));
			}
		}
		let mut res = Self::new(EccKeyPrivP256::import_str(text)?, 0);
		res.upgrade_level(8);
		Ok(res)
	}

	/// Reads a base64 key or a TeamSpeak identity string.
	pub fn from_str(text: &str) -> Result<Self> {
		Self::from_teamspeak_string(text)
	}

	pub fn key(&self) -> &EccKeyPrivP256 {
		&self.key
	}

	pub fn counter(&self) -> u64 {
		self.counter
	}

	pub fn max_counter(&self) -> u64 {
		self.max_counter
	}

	pub fn set_counter(&mut self, counter: u64) {
		self.counter = counter;
	}

	pub fn set_max_counter(&mut self, max_counter: u64) {
		self.max_counter = max_counter;
	}

	pub fn set_key(&mut self, key: EccKeyPrivP256) {
		self.key = key;
	}

	/// The unique id of this identity: `base64(sha1(ts_encoded_public_key))`.
	pub fn uid(&self) -> String {
		self.key.to_pub().get_uid()
	}

	/// The hash-cash level of the current counter.
	pub fn level(&self) -> u8 {
		let omega = self.key.to_pub().to_ts();
		crypto::hash_cash_level(&omega, self.counter)
	}

	/// Searches a counter that reaches `target` level. Only moves forward.
	pub fn upgrade_level(&mut self, target: u8) {
		let omega = self.key.to_pub().to_ts();
		let mut offset = self.max_counter;
		while offset < u64::MAX && crypto::hash_cash_level(&omega, offset) < target {
			offset += 1;
		}
		self.counter = offset;
		self.max_counter = offset;
	}

	/// Loads the identity saved at `path`, or creates and saves a new one.
	///
	/// A file that cannot be read is moved aside as `.bad`, so a new identity is made.
	pub fn load_or_create(path: &std::path::Path) -> Result<Self> {
		if let Ok(text) = std::fs::read_to_string(path) {
			if let Ok(identity) = serde_json::from_str::<Identity>(&text) {
				return Ok(identity);
			}
			let _ = std::fs::rename(path, path.with_extension("bad"));
		}
		let identity = Identity::create();
		if let Some(dir) = path.parent() {
			std::fs::create_dir_all(dir).map_err(|e| Error::Key(e.to_string()))?;
		}
		let text = serde_json::to_string(&identity).map_err(|e| Error::Key(e.to_string()))?;
		std::fs::write(path, text).map_err(|e| Error::Key(e.to_string()))?;
		Ok(identity)
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	const TEST_PRIV_KEY: &str = "MG8DAgeAAgEgAiEA6rtKxDn/o/Bo50rNtAE5Ph3h2RKLHQ0gbFkvm2yA79kCIQCrfzAZts/vHP+3MOetKLjNnpZXt4c6U3UB4gWLKR4H9AIgYTyJofmztcTBjq3KZcDdxu+G4RPVwE5vg8VaN2jbQao=";
	const TEST_UID: &str = "test/9PZ9vww/Bpf5vJxtJhpz80=";

	#[test]
	fn teampeak_identity_string_with_counter() {
		let text = format!("2792354V{TEST_PRIV_KEY}");
		let identity = Identity::from_teamspeak_string(&text).unwrap();
		assert_eq!(identity.uid(), TEST_UID);
		assert_eq!(identity.counter(), 2792354);
		assert_eq!(identity.level(), 21);
	}

	#[test]
	fn plain_key_gets_level_eight() {
		let identity = Identity::from_str(TEST_PRIV_KEY).unwrap();
		assert_eq!(identity.uid(), TEST_UID);
		assert!(identity.level() >= 8);
	}

	#[test]
	fn json_form_keeps_key_and_counter() {
		let mut identity = Identity::from_teamspeak_string(&format!("77V{TEST_PRIV_KEY}")).unwrap();
		identity.set_max_counter(90);
		let text = serde_json::to_string(&identity).unwrap();
		assert!(text.contains("\"key\"") && text.contains("\"counter\":77"));
		let back: Identity = serde_json::from_str(&text).unwrap();
		assert_eq!(back.uid(), TEST_UID);
		assert_eq!(back.counter(), 77);
		assert_eq!(back.max_counter(), 90);
	}

	#[test]
	fn file_roundtrip_makes_one_identity() {
		let dir = std::env::temp_dir().join(format!("ava-ts6-id-test-{}", std::process::id()));
		let path = dir.join("id.json");
		let _ = std::fs::remove_file(&path);
		let first = Identity::load_or_create(&path).unwrap();
		let second = Identity::load_or_create(&path).unwrap();
		assert_eq!(first.uid(), second.uid());
		assert_eq!(first.counter(), second.counter());
		let _ = std::fs::remove_dir_all(&dir);
	}
}
