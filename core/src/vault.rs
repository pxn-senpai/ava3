//! Master password vault: encrypts the local identity files and makes encrypted backups.
//!
//! Plan: `claude/priority3-security-design.md` in the AVA project.
//! - A random 32-byte master key encrypts the data (AES-256-GCM).
//! - The master key is stored wrapped (encrypted) with a key derived from the password
//!   (Argon2id), in `vault.json`. Changing the password only re-wraps the master key.
//! - A backup is one file encrypted with its own password.
//! Wrong passwords and damaged files are always detected by the GCM tag, never silently accepted.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::Path;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use anyhow::{anyhow, bail, Context, Result};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use tsclientlib::Identity;
use zeroize::Zeroizing;

const KEY_LEN: usize = 32;
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;
/// Header of an encrypted file (identity files).
const FILE_MAGIC: &[u8; 7] = b"AVAENC1";
/// Header of an encrypted backup file.
const BACKUP_MAGIC: &[u8; 7] = b"AVABAK1";
/// Argon2id cost: 64 MiB, 3 passes, 1 lane.
const ARGON_M_KIB: u32 = 64 * 1024;
const ARGON_T: u32 = 3;
const ARGON_P: u32 = 1;
/// Shortest password accepted for the master password and for backups.
pub const MIN_PASSWORD_CHARS: usize = 8;
/// Identity file names: letters, digits, dot, dash and underscore only, so a backup cannot
/// write outside the identity folder.
const IDENTITY_JSON: &str = "json";
const IDENTITY_ENC: &str = "enc";

/// The master key. Wiped from memory when dropped.
pub struct MasterKey(Zeroizing<[u8; KEY_LEN]>);

impl MasterKey {
	fn random() -> Self {
		let mut key = [0u8; KEY_LEN];
		OsRng.fill_bytes(&mut key);
		MasterKey(Zeroizing::new(key))
	}

	fn bytes(&self) -> &[u8; KEY_LEN] {
		&self.0
	}
}

/// The content of `vault.json`: the salt and the master key wrapped by the password.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct VaultFile {
	pub version: u32,
	/// Base64 salt for the password key.
	pub salt: String,
	/// Base64 of `nonce || ciphertext` for the master key.
	pub wrapped_key: String,
}

fn random_bytes<const N: usize>() -> [u8; N] {
	let mut out = [0u8; N];
	OsRng.fill_bytes(&mut out);
	out
}

/// Checks the length of a new password. Counts characters, so Persian text counts correctly.
pub fn check_password(password: &str) -> Result<()> {
	if password.chars().count() < MIN_PASSWORD_CHARS {
		bail!("the password must be at least {MIN_PASSWORD_CHARS} characters");
	}
	Ok(())
}

fn derive_key(password: &str, salt: &[u8]) -> Result<Zeroizing<[u8; KEY_LEN]>> {
	let params = Params::new(ARGON_M_KIB, ARGON_T, ARGON_P, Some(KEY_LEN))
		.map_err(|e| anyhow!("key settings are invalid: {e}"))?;
	let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
	let mut out = Zeroizing::new([0u8; KEY_LEN]);
	argon
		.hash_password_into(password.as_bytes(), salt, out.as_mut())
		.map_err(|e| anyhow!("key derivation failed: {e}"))?;
	Ok(out)
}

/// Encrypts with a fresh random nonce. The result is `nonce || ciphertext(with tag)`.
fn seal(key: &[u8; KEY_LEN], plain: &[u8]) -> Result<Vec<u8>> {
	let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| anyhow!("bad key length"))?;
	let nonce_bytes = random_bytes::<NONCE_LEN>();
	let ciphertext = cipher
		.encrypt(Nonce::from_slice(&nonce_bytes), plain)
		.map_err(|_| anyhow!("encryption failed"))?;
	let mut out = nonce_bytes.to_vec();
	out.extend(ciphertext);
	Ok(out)
}

/// Decrypts `nonce || ciphertext`. A wrong key or damaged data gives the same error.
fn open(key: &[u8; KEY_LEN], data: &[u8]) -> Result<Vec<u8>> {
	if data.len() < NONCE_LEN {
		bail!("the data is damaged");
	}
	let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| anyhow!("bad key length"))?;
	let (nonce, ciphertext) = data.split_at(NONCE_LEN);
	cipher
		.decrypt(Nonce::from_slice(nonce), ciphertext)
		.map_err(|_| anyhow!("wrong password or damaged data"))
}

/// Writes through a temporary file, then renames it, so a crash never leaves half a file.
fn write_atomic(path: &Path, data: &[u8]) -> Result<()> {
	let name = path
		.file_name()
		.and_then(|n| n.to_str())
		.ok_or_else(|| anyhow!("bad file name"))?;
	let tmp = path.with_file_name(format!("{name}.tmp"));
	{
		let mut file = fs::File::create(&tmp).context("could not write a file")?;
		file.write_all(data).context("could not write a file")?;
		file.sync_all().context("could not save a file")?;
	}
	fs::rename(&tmp, path).context("could not replace a file")?;
	Ok(())
}

/// Creates a new vault for `password`. Returns the vault file to save and the unlocked key.
pub fn create(password: &str) -> Result<(VaultFile, MasterKey)> {
	check_password(password)?;
	let master = MasterKey::random();
	let file = wrap(&master, password)?;
	Ok((file, master))
}

fn wrap(master: &MasterKey, password: &str) -> Result<VaultFile> {
	let salt = random_bytes::<SALT_LEN>();
	let kek = derive_key(password, &salt)?;
	let wrapped = seal(&kek, master.bytes())?;
	Ok(VaultFile {
		version: 1,
		salt: B64.encode(salt),
		wrapped_key: B64.encode(wrapped),
	})
}

/// Opens the vault with `password`. A wrong password is an error.
pub fn unlock(file: &VaultFile, password: &str) -> Result<MasterKey> {
	let salt = B64.decode(&file.salt).context("the vault file is damaged")?;
	let wrapped = B64.decode(&file.wrapped_key).context("the vault file is damaged")?;
	let kek = derive_key(password, &salt)?;
	let bytes = Zeroizing::new(open(&kek, &wrapped)?);
	if bytes.len() != KEY_LEN {
		bail!("the vault file is damaged");
	}
	let mut key = [0u8; KEY_LEN];
	key.copy_from_slice(&bytes);
	Ok(MasterKey(Zeroizing::new(key)))
}

/// Changes the password. The master key stays the same, so the data does not need to be encrypted again.
pub fn change_password(file: &VaultFile, old: &str, new: &str) -> Result<VaultFile> {
	check_password(new)?;
	let master = unlock(file, old)?;
	wrap(&master, new)
}

/// Reads `vault.json`. Returns `None` when there is no vault (the feature is off).
pub fn load_vault(path: &Path) -> Result<Option<VaultFile>> {
	match fs::read_to_string(path) {
		Ok(text) => Ok(Some(serde_json::from_str(&text).context("the vault file is damaged")?)),
		Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
		Err(e) => Err(e).context("could not read the vault file"),
	}
}

pub fn save_vault(path: &Path, file: &VaultFile) -> Result<()> {
	let text = serde_json::to_string_pretty(file).context("could not encode the vault file")?;
	write_atomic(path, text.as_bytes())
}

/// True when the data has the encrypted-file header.
pub fn is_encrypted(data: &[u8]) -> bool {
	data.starts_with(FILE_MAGIC)
}

/// Encrypts one file's content with the master key.
pub fn encrypt_data(key: &MasterKey, plain: &[u8]) -> Result<Vec<u8>> {
	let mut out = FILE_MAGIC.to_vec();
	out.extend(seal(key.bytes(), plain)?);
	Ok(out)
}

/// Decrypts one file's content. Fails for plain data and for a wrong key.
pub fn decrypt_data(key: &MasterKey, data: &[u8]) -> Result<Vec<u8>> {
	let body = data
		.strip_prefix(FILE_MAGIC.as_slice())
		.ok_or_else(|| anyhow!("the file is not encrypted"))?;
	open(key.bytes(), body)
}

/// Makes an encrypted backup of `plain`, protected by `password` (not the master password).
pub fn create_backup(password: &str, plain: &[u8]) -> Result<Vec<u8>> {
	check_password(password)?;
	let salt = random_bytes::<SALT_LEN>();
	let kek = derive_key(password, &salt)?;
	let mut out = BACKUP_MAGIC.to_vec();
	out.extend(salt);
	out.extend(seal(&kek, plain)?);
	Ok(out)
}

/// Opens a backup made by [`create_backup`].
pub fn open_backup(password: &str, data: &[u8]) -> Result<Vec<u8>> {
	let body = data
		.strip_prefix(BACKUP_MAGIC.as_slice())
		.ok_or_else(|| anyhow!("this is not an ava backup"))?;
	if body.len() < SALT_LEN {
		bail!("the backup is damaged");
	}
	let (salt, rest) = body.split_at(SALT_LEN);
	let kek = derive_key(password, salt)?;
	open(&kek, rest).map_err(|_| anyhow!("wrong backup password or damaged backup"))
}

/// Identity file names must be simple, so that nothing can be written outside the folder.
pub fn valid_identity_name(name: &str) -> bool {
	!name.is_empty()
		&& name.len() <= 240
		&& name != "."
		&& name != ".."
		&& name.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
}

/// Reads one identity file of the folder, decrypting it with `key` when given.
fn read_identity_text(dir: &Path, name: &str, key: Option<&MasterKey>) -> Result<Option<String>> {
	let enc = dir.join(format!("{name}.{IDENTITY_ENC}"));
	let plain = dir.join(format!("{name}.{IDENTITY_JSON}"));
	if enc.exists() {
		let key = key.ok_or_else(|| anyhow!("the vault is locked"))?;
		let data = fs::read(&enc).context("could not read an identity")?;
		let text = decrypt_data(key, &data)?;
		return Ok(Some(String::from_utf8(text).context("an identity is damaged")?));
	}
	if plain.exists() {
		let text = fs::read_to_string(&plain).context("could not read an identity")?;
		return Ok(Some(text));
	}
	Ok(None)
}

/// Writes one identity file. Encrypted when `key` is given, plain otherwise.
fn write_identity_text(dir: &Path, name: &str, text: &str, key: Option<&MasterKey>) -> Result<()> {
	fs::create_dir_all(dir).context("could not create the identity folder")?;
	match key {
		Some(key) => {
			let sealed = encrypt_data(key, text.as_bytes())?;
			write_atomic(&dir.join(format!("{name}.{IDENTITY_ENC}")), &sealed)?;
			// The plain copy is removed only after the encrypted one is saved.
			let _ = fs::remove_file(dir.join(format!("{name}.{IDENTITY_JSON}")));
		}
		None => write_atomic(&dir.join(format!("{name}.{IDENTITY_JSON}")), text.as_bytes())?,
	}
	Ok(())
}

/// Loads the identity called `name` in `dir`, or creates one. With a key, the identity is
/// kept encrypted. Without a key (vault off), it is kept as plain text, as before.
pub fn load_or_create_identity(dir: &Path, name: &str, key: Option<&MasterKey>) -> Result<Identity> {
	if !valid_identity_name(name) {
		bail!("bad identity name");
	}
	if let Some(text) = read_identity_text(dir, name, key)? {
		if let Ok(identity) = serde_json::from_str::<Identity>(&text) {
			return Ok(identity);
		}
		// Damaged: keep the old file aside, as the plain loader does, and make a new identity.
		for ext in [IDENTITY_ENC, IDENTITY_JSON] {
			let path = dir.join(format!("{name}.{ext}"));
			if path.exists() {
				let _ = fs::rename(&path, path.with_extension("bad"));
			}
		}
	}
	let identity = Identity::create();
	let text = serde_json::to_string(&identity).context("could not encode the identity")?;
	write_identity_text(dir, name, &text, key)?;
	Ok(identity)
}

/// Turns every plain identity (`*.json`) in `dir` into an encrypted one (`*.enc`).
/// A plain file is removed only after its encrypted copy has been read back and matches.
/// Returns how many files were converted.
pub fn encrypt_identities(dir: &Path, key: &MasterKey) -> Result<usize> {
	let mut count = 0;
	if !dir.exists() {
		return Ok(0);
	}
	for entry in fs::read_dir(dir).context("could not read the identity folder")? {
		let path = entry?.path();
		if path.extension().and_then(|e| e.to_str()) != Some(IDENTITY_JSON) {
			continue;
		}
		let Some(name) = path.file_stem().and_then(|s| s.to_str()).map(str::to_owned) else {
			continue;
		};
		let plain = fs::read(&path).context("could not read an identity")?;
		let enc_path = dir.join(format!("{name}.{IDENTITY_ENC}"));
		let sealed = encrypt_data(key, &plain)?;
		write_atomic(&enc_path, &sealed)?;
		let back = decrypt_data(key, &fs::read(&enc_path)?)?;
		if back != plain {
			bail!("verification failed for an identity; nothing was removed");
		}
		fs::remove_file(&path).context("could not remove the plain identity")?;
		count += 1;
	}
	Ok(count)
}

/// Turns encrypted identities back into plain files (used when the vault is turned off).
/// Returns how many files were converted.
pub fn decrypt_identities(dir: &Path, key: &MasterKey) -> Result<usize> {
	let mut count = 0;
	if !dir.exists() {
		return Ok(0);
	}
	for entry in fs::read_dir(dir).context("could not read the identity folder")? {
		let path = entry?.path();
		if path.extension().and_then(|e| e.to_str()) != Some(IDENTITY_ENC) {
			continue;
		}
		let Some(name) = path.file_stem().and_then(|s| s.to_str()).map(str::to_owned) else {
			continue;
		};
		let plain = decrypt_data(key, &fs::read(&path)?)?;
		let json_path = dir.join(format!("{name}.{IDENTITY_JSON}"));
		write_atomic(&json_path, &plain)?;
		if fs::read(&json_path)? != plain {
			bail!("verification failed for an identity; nothing was removed");
		}
		fs::remove_file(&path).context("could not remove the encrypted identity")?;
		count += 1;
	}
	Ok(count)
}

/// Everything a backup holds: identity texts by file name.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct BackupBundle {
	pub format: String,
	pub version: u32,
	pub identities: BTreeMap<String, String>,
}

const BUNDLE_FORMAT: &str = "ava-identities";

/// Reads every identity of `dir` into a bundle.
pub fn collect_bundle(dir: &Path, key: Option<&MasterKey>) -> Result<BackupBundle> {
	let mut identities = BTreeMap::new();
	if dir.exists() {
		for entry in fs::read_dir(dir).context("could not read the identity folder")? {
			let path = entry?.path();
			let ext = path.extension().and_then(|e| e.to_str());
			if ext != Some(IDENTITY_JSON) && ext != Some(IDENTITY_ENC) {
				continue;
			}
			let Some(name) = path.file_stem().and_then(|s| s.to_str()).map(str::to_owned) else {
				continue;
			};
			if !valid_identity_name(&name) {
				continue;
			}
			if let Some(text) = read_identity_text(dir, &name, key)? {
				identities.insert(name, text);
			}
		}
	}
	Ok(BackupBundle {
		format: BUNDLE_FORMAT.into(),
		version: 1,
		identities,
	})
}

/// Serialises a bundle to JSON bytes, to be given to [`create_backup`].
pub fn bundle_bytes(bundle: &BackupBundle) -> Result<Vec<u8>> {
	serde_json::to_vec(bundle).context("could not encode the backup")
}

/// Reads and checks a bundle from decrypted backup bytes.
pub fn parse_bundle(data: &[u8]) -> Result<BackupBundle> {
	let bundle: BackupBundle = serde_json::from_slice(data).context("the backup is damaged")?;
	if bundle.format != BUNDLE_FORMAT {
		bail!("this is not an ava identity backup");
	}
	for (name, text) in &bundle.identities {
		if !valid_identity_name(name) {
			bail!("the backup has an invalid identity name");
		}
		serde_json::from_str::<Identity>(text).context("the backup has a damaged identity")?;
	}
	Ok(bundle)
}

/// What to do with an identity that exists both here and in the backup.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Choice {
	/// Keep the identity on this computer.
	Keep,
	/// Replace it with the one from the backup.
	UseBackup,
}

/// Names that exist here with different content than in the backup. Each needs a [`Choice`].
pub fn conflicts(bundle: &BackupBundle, dir: &Path, key: Option<&MasterKey>) -> Result<Vec<String>> {
	let mut out = Vec::new();
	for (name, text) in &bundle.identities {
		if let Some(current) = read_identity_text(dir, name, key)? {
			if current != *text {
				out.push(name.clone());
			}
		}
	}
	Ok(out)
}

/// Writes the bundle into `dir`. Identities not in `choices` are kept when they conflict.
/// Returns how many identities were written.
pub fn restore(
	bundle: &BackupBundle,
	dir: &Path,
	key: Option<&MasterKey>,
	choices: &BTreeMap<String, Choice>,
) -> Result<usize> {
	let mut written = 0;
	for (name, text) in &bundle.identities {
		let current = read_identity_text(dir, name, key)?;
		let replace = match &current {
			None => true,
			Some(existing) if existing == text => false,
			Some(_) => matches!(choices.get(name), Some(Choice::UseBackup)),
		};
		if replace {
			write_identity_text(dir, name, text, key)?;
			written += 1;
		}
	}
	Ok(written)
}

#[cfg(test)]
mod tests {
	use super::*;

	fn temp(name: &str) -> std::path::PathBuf {
		let dir = std::env::temp_dir().join(format!("ava-vault-{name}-{}", std::process::id()));
		let _ = fs::remove_dir_all(&dir);
		fs::create_dir_all(&dir).unwrap();
		dir
	}

	#[test]
	fn file_round_trip_and_wrong_key() {
		let (_, key) = create("correct horse").unwrap();
		let data = encrypt_data(&key, b"secret").unwrap();
		assert!(is_encrypted(&data));
		assert_eq!(decrypt_data(&key, &data).unwrap(), b"secret");
		let other = MasterKey::random();
		assert!(decrypt_data(&other, &data).is_err());
	}

	#[test]
	fn plain_data_is_not_accepted_as_encrypted() {
		let key = MasterKey::random();
		assert!(decrypt_data(&key, b"{\"plain\":true}").is_err());
	}

	#[test]
	fn tampered_file_is_rejected() {
		let key = MasterKey::random();
		let mut data = encrypt_data(&key, b"secret").unwrap();
		let last = data.len() - 1;
		data[last] ^= 0x01;
		assert!(decrypt_data(&key, &data).is_err());
	}

	#[test]
	fn vault_unlocks_with_right_password_only() {
		let (file, key) = create("correct horse").unwrap();
		let data = encrypt_data(&key, b"hello").unwrap();
		let unlocked = unlock(&file, "correct horse").unwrap();
		assert_eq!(decrypt_data(&unlocked, &data).unwrap(), b"hello");
		assert!(unlock(&file, "wrong password").is_err());
	}

	#[test]
	fn short_password_is_refused() {
		assert!(create("short").is_err());
		assert!(check_password("کوتاه").is_err());
		assert!(check_password("هشت حرف!").is_ok());
	}

	#[test]
	fn change_password_keeps_the_data_readable() {
		let (file, key) = create("first password").unwrap();
		let data = encrypt_data(&key, b"kept").unwrap();
		let new_file = change_password(&file, "first password", "second password").unwrap();
		assert!(unlock(&new_file, "first password").is_err());
		let unlocked = unlock(&new_file, "second password").unwrap();
		assert_eq!(decrypt_data(&unlocked, &data).unwrap(), b"kept");
	}

	#[test]
	fn vault_file_saves_and_loads() {
		let dir = temp("vaultfile");
		let path = dir.join("vault.json");
		assert!(load_vault(&path).unwrap().is_none());
		let (file, _) = create("correct horse").unwrap();
		save_vault(&path, &file).unwrap();
		assert_eq!(load_vault(&path).unwrap(), Some(file));
		let _ = fs::remove_dir_all(&dir);
	}

	#[test]
	fn backup_round_trip_and_wrong_password() {
		let backup = create_backup("backup pass", b"bundle").unwrap();
		assert_eq!(open_backup("backup pass", &backup).unwrap(), b"bundle");
		assert!(open_backup("other pass", &backup).is_err());
		assert!(open_backup("backup pass", b"not a backup").is_err());
	}

	#[test]
	fn identity_names_are_checked() {
		assert!(valid_identity_name("ts.example.com_9987"));
		assert!(!valid_identity_name("../evil"));
		assert!(!valid_identity_name("a/b"));
		assert!(!valid_identity_name(".."));
		assert!(!valid_identity_name(""));
	}

	#[test]
	fn plain_identities_are_encrypted_and_back() {
		let dir = temp("migrate");
		let plain = dir.join("one.json");
		fs::write(&plain, b"{\"fake\":1}").unwrap();
		let key = MasterKey::random();
		assert_eq!(encrypt_identities(&dir, &key).unwrap(), 1);
		assert!(!plain.exists());
		assert!(dir.join("one.enc").exists());
		assert_eq!(decrypt_identities(&dir, &key).unwrap(), 1);
		assert_eq!(fs::read(&plain).unwrap(), b"{\"fake\":1}");
		assert!(!dir.join("one.enc").exists());
		let _ = fs::remove_dir_all(&dir);
	}

	#[test]
	fn bundle_restore_keeps_or_replaces_by_choice() {
		let dir = temp("restore");
		let key = MasterKey::random();
		let identity = Identity::create();
		let mine = serde_json::to_string(&identity).unwrap();
		write_identity_text(&dir, "srv", &mine, Some(&key)).unwrap();

		let other = Identity::create();
		let theirs = serde_json::to_string(&other).unwrap();
		let mut bundle = BackupBundle {
			format: BUNDLE_FORMAT.into(),
			version: 1,
			identities: BTreeMap::new(),
		};
		bundle.identities.insert("srv".into(), theirs.clone());
		bundle.identities.insert("new".into(), theirs.clone());

		assert_eq!(conflicts(&bundle, &dir, Some(&key)).unwrap(), vec!["srv".to_string()]);

		// Keep the current one on conflict: only the new identity is written.
		let mut choices = BTreeMap::new();
		choices.insert("srv".to_string(), Choice::Keep);
		assert_eq!(restore(&bundle, &dir, Some(&key), &choices).unwrap(), 1);
		assert_eq!(read_identity_text(&dir, "srv", Some(&key)).unwrap().unwrap(), mine);

		// Use the backup on conflict.
		choices.insert("srv".to_string(), Choice::UseBackup);
		assert_eq!(restore(&bundle, &dir, Some(&key), &choices).unwrap(), 1);
		assert_eq!(read_identity_text(&dir, "srv", Some(&key)).unwrap().unwrap(), theirs);
		let _ = fs::remove_dir_all(&dir);
	}

	#[test]
	fn bundle_with_bad_name_is_refused() {
		let mut identities = BTreeMap::new();
		identities.insert("../escape".to_string(), serde_json::to_string(&Identity::create()).unwrap());
		let bundle = BackupBundle {
			format: BUNDLE_FORMAT.into(),
			version: 1,
			identities,
		};
		let bytes = bundle_bytes(&bundle).unwrap();
		assert!(parse_bundle(&bytes).is_err());
	}
}
