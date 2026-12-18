//! Hamseda desktop shell.
//!
//! The React UI calls two commands (`connect_server`, `send_action`). Events from the
//! Rust core are forwarded to the window as `hamseda://event`, with the JSON shapes in
//! `core/src/protocol.rs` (the same shapes the UI already uses from the Node bridge).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use hamseda_core::protocol::{Action, Event};
use hamseda_core::session::{spawn_session, SessionHandle};
use hamseda_core::vault::{self, BackupBundle, Choice, MasterKey};
use serde::Serialize;
use std::collections::BTreeMap;
use std::time::{Duration, Instant};
use std::path::PathBuf;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::image::Image;
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_autostart::{ManagerExt, MacosLauncher};
use tauri_plugin_global_shortcut::Shortcut;
#[cfg(not(windows))]
use tauri_plugin_global_shortcut::GlobalShortcutExt;
use tauri_plugin_global_shortcut::ShortcutState;
use tokio::sync::mpsc;

mod logs;
#[cfg(windows)]
mod talk_key;
mod overlay;

/// Name of the event the UI listens to.
const EVENT_NAME: &str = "hamseda://event";

#[derive(Default)]
struct AppState {
	/// Running sessions, by the connection id the UI chose (the bookmark id).
	sessions: Mutex<HashMap<String, ActiveSession>>,
	next_generation: AtomicU64,
	/// Closing the window hides it in the tray instead of quitting. Set by the UI.
	close_to_tray: AtomicBool,
	/// The master password state: the unlocked key and a backup waiting for the user's choices.
	vault: Mutex<VaultState>,
	/// The game overlay key the user chose, if any.
	overlay_key: Mutex<Option<Shortcut>>,
	/// The push-to-talk key the user chose, if any.
	#[cfg(not(windows))]
	ptt_key: Mutex<Option<Shortcut>>,
	/// Watches the talk key without taking it from other programs.
	#[cfg(windows)]
	talk_key: std::sync::Arc<talk_key::TalkKey>,
	/// Whether the app window has the focus. The talk key is only taken from other
	/// programs while the window does not have it, so it still types here.
	#[cfg(not(windows))]
	window_focused: AtomicBool,
}

#[derive(Default)]
struct VaultState {
	key: Option<MasterKey>,
	pending_restore: Option<BackupBundle>,
	master_limit: Limiter,
	backup_limit: Limiter,
}

/// Slows down guessing: after each wrong password the next try must wait longer.
/// Master password: 1, 2, 4 ... seconds (at most 60). Backup password: 2 minutes after 5 wrong tries.
#[derive(Default)]
struct Limiter {
	failures: u32,
	next_try: Option<Instant>,
}

impl Limiter {
	fn check(&self) -> Result<(), String> {
		if let Some(t) = self.next_try {
			let now = Instant::now();
			if now < t {
				return Err(format!("wait {} seconds", (t - now).as_secs() + 1));
			}
		}
		Ok(())
	}

	fn record(&mut self, ok: bool, backup: bool) {
		if ok {
			*self = Limiter::default();
			return;
		}
		self.failures = self.failures.saturating_add(1);
		let delay = if backup {
			if self.failures >= 5 { 120 } else { 0 }
		} else {
			(1u64 << (self.failures - 1).min(6)).min(60)
		};
		self.next_try = if delay > 0 { Some(Instant::now() + Duration::from_secs(delay)) } else { None };
	}
}

/// Runs one password check with the slow-down rule: refused while waiting, and counted when wrong.
fn password_attempt<T>(
	state: &AppState,
	backup: bool,
	check: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
	{
		let guard = lock_vault(state)?;
		if backup {
			guard.backup_limit.check()?;
		} else {
			guard.master_limit.check()?;
		}
	}
	let result = check();
	let mut guard = lock_vault(state)?;
	if backup {
		guard.backup_limit.record(result.is_ok(), true);
	} else {
		guard.master_limit.record(result.is_ok(), false);
	}
	result
}

struct ActiveSession {
	generation: u64,
	handle: SessionHandle,
}

/// Opens a connection to a TeamSpeak 3 server. Replacing a session with the same id
/// sends a disconnect action to the old session before storing the new one.
#[tauri::command]
async fn connect_server(
	app: AppHandle,
	state: State<'_, AppState>,
	conn_id: String,
	address: String,
	port: u16,
	nickname: String,
	password: Option<String>,
) -> Result<(), String> {
	// One identity per server, kept in the app's data folder, so the server knows this user again.
	let data_dir = app.path().app_data_dir().map_err(|e| format!("no app data folder: {e}"))?;
	let file_name: String = format!("{address}_{port}")
		.chars()
		.map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' { c } else { '_' })
		.collect();
	// With the master password on, the identity is kept encrypted; it needs the unlocked key.
	let identity = {
		let vault = state.vault.lock().map_err(|_| "internal lock error".to_string())?;
		let vault_on = data_dir.join("vault.json").exists();
		if vault_on && vault.key.is_none() {
			return Err("the vault is locked".to_string());
		}
		vault::load_or_create_identity(&data_dir.join("identities"), &file_name, vault.key.as_ref())
			.map_err(|e| format!("{e:#}"))?
	};

	let (tx, mut rx) = mpsc::unbounded_channel::<Event>();
	let generation = state.next_generation.fetch_add(1, Ordering::Relaxed);
	let mut sessions = state
		.sessions
		.lock()
		.map_err(|_| "internal lock error".to_string())?;
	let handle = spawn_session(conn_id.clone(), address, port, nickname, password, identity, tx);
	if let Some(old) = sessions.insert(conn_id.clone(), ActiveSession { generation, handle }) {
		// Dropping the sender alone does not stop a connected session; request a clean exit.
		let _ = old.handle.actions.send(Action::Disconnect);
	}
	drop(sessions);

	// Ignore queued events from replaced sessions that reuse the same bookmark id.
	let forward_app = app.clone();
	tokio::spawn(async move {
		while let Some(event) = rx.recv().await {
			let current = forward_app
				.state::<AppState>()
				.sessions
				.lock()
				.ok()
				.and_then(|sessions| sessions.get(&conn_id).map(|s| s.generation));
			if current == Some(generation) {
				let _ = forward_app.emit(EVENT_NAME, event);
			}
		}
	});
	Ok(())
}

/// What the admin panel asks ServerQuery to run.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct QueryRequest {
	host: String,
	port: u16,
	#[serde(default)]
	login: String,
	#[serde(default)]
	password: String,
	#[serde(default)]
	api_key: String,
	#[serde(default, alias = "server_id")]
	server_id: u32,
	command: String,
	/// "raw" (TCP 10011, TeamSpeak 3) or "web" (WebQuery HTTP 10080, TeamSpeak 6).
	#[serde(default)]
	protocol: Option<String>,
	#[serde(default)]
	args: std::collections::HashMap<String, String>,
}

/// Runs one allowed ServerQuery command and returns its rows (the admin panel's read and unban calls).
#[tauri::command]
async fn query_run(req: QueryRequest) -> Result<Vec<hamseda_core::query::Row>, String> {
	let mut args: Vec<(String, String)> = req.args.into_iter().collect();
	args.sort();
	let result = if req.protocol.as_deref() == Some("web") {
		hamseda_core::query::run_web(&req.host, req.port, &req.api_key, req.server_id, &req.command, &args).await
	} else {
		hamseda_core::query::run(&req.host, req.port, &req.login, &req.password, req.server_id, &req.command, &args).await
	};
	result.map_err(|e| format!("{e:#}"))
}

/// Lists microphones and speakers for the settings screen.
#[tauri::command]
fn list_audio_devices() -> hamseda_core::audio::AudioDevices {
	hamseda_core::audio::list_devices()
}

/// Sends a UI action (join, chat, mute/deafen, disconnect) to a running session.
#[tauri::command]
fn send_action(state: State<'_, AppState>, conn_id: String, action: Action) -> Result<(), String> {
	let sessions = state
		.sessions
		.lock()
		.map_err(|_| "internal lock error".to_string())?;
	let handle = sessions
		.get(&conn_id)
		.ok_or_else(|| "this server is not connected".to_string())?;
	handle
		.handle
		.actions
		.send(action)
		.map_err(|_| "the connection has already closed".to_string())
}

/// Appends one line to the chat or debug log in the app's logs folder.
#[tauri::command]
fn append_log(app: AppHandle, file: String, line: String, max_bytes: u64) -> Result<(), String> {
	let dir = logs_dir(&app)?;
	logs::append_line(&dir, &file, &line, max_bytes).map_err(|e| e.to_string())
}

/// Opens the logs folder in the system file manager.
#[tauri::command]
fn open_logs_dir(app: AppHandle) -> Result<(), String> {
	let dir = logs_dir(&app)?;
	let opener = if cfg!(target_os = "windows") {
		"explorer"
	} else if cfg!(target_os = "macos") {
		"open"
	} else {
		"xdg-open"
	};
	std::process::Command::new(opener)
		.arg(&dir)
		.spawn()
		.map(|_| ())
		.map_err(|e| e.to_string())
}

/// Turns starting with Windows on or off.
#[tauri::command]
fn set_autostart(app: AppHandle, on: bool) -> Result<(), String> {
	let manager = app.autolaunch();
	let result = if on { manager.enable() } else { manager.disable() };
	result.map_err(|e| e.to_string())
}

/// Tray icon colors. "blue" is the app's own icon; the others are tinted copies.
const TRAY_ICONS: &[(&str, &[u8])] = &[
	("gold", include_bytes!("../icons/tray-gold.png")),
	("green", include_bytes!("../icons/tray-green.png")),
	("pink", include_bytes!("../icons/tray-pink.png")),
];

/// Changes the small tray icon next to the clock. Only the tray changes; the
/// window and installer icons stay as they were built.
#[tauri::command]
fn tray_set_style(app: AppHandle, name: String) -> Result<(), String> {
	let Some(tray) = app.tray_by_id("main-tray") else {
		return Ok(());
	};
	let icon: Option<Image<'static>> = if name == "blue" {
		app.default_window_icon().cloned().map(|i| i.to_owned())
	} else {
		let (_, bytes) = TRAY_ICONS
			.iter()
			.find(|(n, _)| *n == name)
			.ok_or_else(|| format!("unknown tray style: {name}"))?;
		Some(Image::from_bytes(bytes).map_err(|e| e.to_string())?)
	};
	tray.set_icon(icon).map_err(|e| e.to_string())
}

/// Chooses whether closing the window keeps ava in the tray.
#[tauri::command]
fn set_close_to_tray(state: State<'_, AppState>, on: bool) {
	state.close_to_tray.store(on, Ordering::Relaxed);
}

fn logs_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
	Ok(app
		.path()
		.app_data_dir()
		.map_err(|e| format!("no app data folder: {e}"))?
		.join("logs"))
}

fn show_main_window(app: &AppHandle) {
	if let Some(window) = app.get_webview_window("main") {
		let _ = window.show();
		let _ = window.unminimize();
		let _ = window.set_focus();
	}
}

/// The icon next to the clock: a left click opens the window, the menu shows or quits.
fn build_tray(app: &tauri::App) -> tauri::Result<()> {
	let show = MenuItem::with_id(app, "show", "نمایش ava", true, None::<&str>)?;
	let quit = MenuItem::with_id(app, "quit", "خروج", true, None::<&str>)?;
	let menu = Menu::with_items(app, &[&show, &quit])?;
	let mut builder = TrayIconBuilder::with_id("main-tray")
		.menu(&menu)
		.tooltip("ava")
		.on_menu_event(|app, event| match event.id().as_ref() {
			"show" => show_main_window(app),
			"quit" => app.exit(0),
			_ => {}
		})
		.on_tray_icon_event(|tray, event| {
			if let TrayIconEvent::Click {
				button: MouseButton::Left,
				button_state: MouseButtonState::Up,
				..
			} = event
			{
				show_main_window(tray.app_handle());
			}
		});
	if let Some(icon) = app.default_window_icon() {
		builder = builder.icon(icon.clone());
	}
	builder.build(app)?;
	Ok(())
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
	app.path().app_data_dir().map_err(|e| format!("no app data folder: {e}"))
}

/// Largest background picture we keep, in bytes.
const BACKGROUND_MAX_BYTES: usize = 15 * 1024 * 1024;

/// The picture for one place: "server" is the picture inside a server, anything else is the home screen.
fn background_file(app: &AppHandle, slot: Option<&str>) -> Result<PathBuf, String> {
	let name = if slot == Some("server") { "background-server.jpg" } else { "background.jpg" };
	Ok(data_dir(app)?.join(name))
}

/// Only JPEG pictures are kept, and only up to the size limit. The app shrinks pictures before sending them.
fn check_background(bytes: &[u8]) -> Result<(), String> {
	if bytes.len() > BACKGROUND_MAX_BYTES {
		return Err("the picture is larger than 15 MB".into());
	}
	if bytes.len() < 3 || bytes[..3] != [0xFF, 0xD8, 0xFF] {
		return Err("only JPEG pictures are supported".into());
	}
	Ok(())
}

/// The stored background as a data URL, or None when there is none.
#[tauri::command]
fn background_get(app: AppHandle, slot: Option<String>) -> Result<Option<String>, String> {
	use base64::Engine as _;
	let path = background_file(&app, slot.as_deref())?;
	if !path.exists() {
		return Ok(None);
	}
	let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
	Ok(Some(format!(
		"data:image/jpeg;base64,{}",
		base64::engine::general_purpose::STANDARD.encode(bytes)
	)))
}

/// Stores a background picture sent as base64 JPEG.
#[tauri::command]
fn background_set(app: AppHandle, data: String, slot: Option<String>) -> Result<(), String> {
	use base64::Engine as _;
	let bytes = base64::engine::general_purpose::STANDARD
		.decode(data.as_bytes())
		.map_err(|e| format!("bad picture data: {e}"))?;
	check_background(&bytes)?;
	let path = background_file(&app, slot.as_deref())?;
	if let Some(dir) = path.parent() {
		std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
	}
	// Write to a temporary file first, so a failed write never leaves a broken picture.
	let tmp = path.with_extension("jpg.tmp");
	std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
	std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

/// Removes the stored background. Nothing stored is not an error.
#[tauri::command]
fn background_clear(app: AppHandle, slot: Option<String>) -> Result<(), String> {
	let path = background_file(&app, slot.as_deref())?;
	match std::fs::remove_file(&path) {
		Ok(()) => Ok(()),
		Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
		Err(e) => Err(e.to_string()),
	}
}

/// Largest custom font we keep, in bytes.
const FONT_MAX_BYTES: usize = 10 * 1024 * 1024;

fn fonts_dir(app: &AppHandle) -> Result<PathBuf, String> {
	let dir = data_dir(app)?.join("fonts");
	std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
	Ok(dir)
}

/// Keeps only plain file names with a font extension, so a name can never point outside the fonts folder.
/// Returns "type" when the name is not allowed.
fn safe_font_name(name: &str) -> Result<String, String> {
	let chars_ok = name
		.chars()
		.all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ' ' | '.'));
	let lower = name.to_ascii_lowercase();
	let ext_ok = [".ttf", ".otf", ".woff", ".woff2"].iter().any(|e| lower.ends_with(e));
	if name.is_empty() || name.len() > 96 || name.starts_with('.') || !chars_ok || !ext_ok {
		return Err("type".into());
	}
	Ok(name.to_string())
}

/// Accepts TrueType, OpenType and WOFF files only, and only up to the size limit.
/// Returns "type" or "size" so the page can show the right message.
fn check_font(bytes: &[u8]) -> Result<(), String> {
	if bytes.len() > FONT_MAX_BYTES {
		return Err("size".into());
	}
	let magic: &[u8] = bytes.get(..4).unwrap_or(&[]);
	let known = matches!(
		magic,
		[0x00, 0x01, 0x00, 0x00] | [b't', b'r', b'u', b'e'] | [b'O', b'T', b'T', b'O'] | [b'w', b'O', b'F', b'F'] | [b'w', b'O', b'F', b'2']
	);
	if !known {
		return Err("type".into());
	}
	Ok(())
}

/// File names of the custom fonts the user added.
#[tauri::command]
fn fonts_list(app: AppHandle) -> Result<Vec<String>, String> {
	let dir = fonts_dir(&app)?;
	let mut names: Vec<String> = std::fs::read_dir(&dir)
		.map_err(|e| e.to_string())?
		.filter_map(|e| e.ok())
		.filter_map(|e| e.file_name().into_string().ok())
		.filter(|n| safe_font_name(n).is_ok())
		.collect();
	names.sort();
	Ok(names)
}

/// One custom font as base64, so the page can load it.
#[tauri::command]
fn font_read(app: AppHandle, name: String) -> Result<String, String> {
	use base64::Engine as _;
	let name = safe_font_name(&name)?;
	let bytes = std::fs::read(fonts_dir(&app)?.join(&name)).map_err(|e| e.to_string())?;
	Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Stores a font the user picked, sent as base64. Returns the stored name.
#[tauri::command]
fn font_add(app: AppHandle, name: String, data: String) -> Result<String, String> {
	use base64::Engine as _;
	let name = safe_font_name(&name)?;
	// Refuse huge data before decoding: base64 text is about a third larger than the file.
	if data.len() > FONT_MAX_BYTES / 3 * 4 + 8 {
		return Err("size".into());
	}
	let bytes = base64::engine::general_purpose::STANDARD
		.decode(data.as_bytes())
		.map_err(|_| "type".to_string())?;
	check_font(&bytes)?;
	let dir = fonts_dir(&app)?;
	let path = dir.join(&name);
	if path.exists() {
		return Err("exists".into());
	}
	let tmp = dir.join(format!(
		".{name}.{}.{}.tmp",
		std::process::id(),
		std::time::SystemTime::now()
			.duration_since(std::time::UNIX_EPOCH)
			.map(|d| d.as_nanos())
			.unwrap_or(0)
	));
	std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
	std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
	Ok(name)
}

/// Removes a custom font. Nothing stored is not an error.
#[tauri::command]
fn font_remove(app: AppHandle, name: String) -> Result<(), String> {
	let name = safe_font_name(&name)?;
	match std::fs::remove_file(fonts_dir(&app)?.join(&name)) {
		Ok(()) => Ok(()),
		Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
		Err(e) => Err(e.to_string()),
	}
}

fn vault_file(app: &AppHandle) -> Result<PathBuf, String> {
	Ok(data_dir(app)?.join("vault.json"))
}

fn identities_dir(app: &AppHandle) -> Result<PathBuf, String> {
	Ok(data_dir(app)?.join("identities"))
}

fn backups_dir(app: &AppHandle) -> Result<PathBuf, String> {
	Ok(data_dir(app)?.join("backups"))
}

fn err<E: std::fmt::Display>(e: E) -> String {
	format!("{e:#}")
}

fn lock_vault(state: &AppState) -> Result<std::sync::MutexGuard<'_, VaultState>, String> {
	state.vault.lock().map_err(|_| "internal lock error".to_string())
}

/// Path of a backup in the Downloads folder. Only plain .avabackup file names are accepted.
fn download_backup_path(file_name: &str) -> Result<PathBuf, String> {
	let ok = file_name.ends_with(".avabackup")
		&& !file_name.contains(['/', '\\'])
		&& file_name != ".avabackup";
	if !ok {
		return Err("this backup file is not allowed".into());
	}
	Ok(downloads_dir().join(file_name))
}

/// Path of a backup chosen in the list. Only plain file names inside the backups folder are accepted.
fn backup_path(app: &AppHandle, file_name: &str) -> Result<PathBuf, String> {
	let ok = file_name.ends_with(".avabackup")
		&& !file_name.contains(['/', '\\'])
		&& file_name != ".avabackup";
	if !ok {
		return Err("this backup file is not allowed".into());
	}
	Ok(backups_dir(app)?.join(file_name))
}

#[derive(Serialize)]
struct VaultStatus {
	enabled: bool,
	unlocked: bool,
}

/// Whether the master password is on, and whether it is unlocked right now.
#[tauri::command]
fn vault_status(app: AppHandle, state: State<'_, AppState>) -> Result<VaultStatus, String> {
	let enabled = vault::load_vault(&vault_file(&app)?).map_err(err)?.is_some();
	let unlocked = lock_vault(&state)?.key.is_some();
	Ok(VaultStatus { enabled, unlocked })
}

/// Turns the master password on. Existing identities are encrypted. Returns how many were converted.
#[tauri::command]
fn vault_enable(app: AppHandle, state: State<'_, AppState>, password: String) -> Result<usize, String> {
	let path = vault_file(&app)?;
	if vault::load_vault(&path).map_err(err)?.is_some() {
		return Err("the master password is already on".into());
	}
	let (file, key) = vault::create(&password).map_err(err)?;
	vault::save_vault(&path, &file).map_err(err)?;
	let converted = vault::encrypt_identities(&identities_dir(&app)?, &key).map_err(err)?;
	lock_vault(&state)?.key = Some(key);
	Ok(converted)
}

/// Unlocks with the master password. A wrong password is refused.
#[tauri::command]
fn vault_unlock(app: AppHandle, state: State<'_, AppState>, password: String) -> Result<(), String> {
	let file = vault::load_vault(&vault_file(&app)?)
		.map_err(err)?
		.ok_or("the master password is not on")?;
	let key = password_attempt(&state, false, || vault::unlock(&file, &password).map_err(err))?;
	// Encrypt any plain identity left from an interrupted change. Nothing is lost if this fails.
	if let Err(e) = vault::encrypt_identities(&identities_dir(&app)?, &key) {
		eprintln!("could not encrypt leftover identities: {e:#}");
	}
	lock_vault(&state)?.key = Some(key);
	Ok(())
}

/// Locks: the key is removed from memory, and new connections need the password again.
#[tauri::command]
fn vault_lock(state: State<'_, AppState>) -> Result<(), String> {
	let mut guard = lock_vault(&state)?;
	guard.key = None;
	// An opened backup holds identity secrets in memory; locking must not leave it behind.
	guard.pending_restore = None;
	Ok(())
}

/// Refuses the action while the master password is on and the vault is locked.
fn require_unlocked(app: &AppHandle, state: &AppState) -> Result<(), String> {
	if vault_file(app)?.exists() && lock_vault(state)?.key.is_none() {
		return Err("the vault is locked".into());
	}
	Ok(())
}

#[tauri::command]
fn vault_change_password(
	app: AppHandle,
	state: State<'_, AppState>,
	old_password: String,
	new_password: String,
) -> Result<(), String> {
	let path = vault_file(&app)?;
	let file = vault::load_vault(&path).map_err(err)?.ok_or("the master password is not on")?;
	let updated = password_attempt(&state, false, || {
		vault::change_password(&file, &old_password, &new_password).map_err(err)
	})?;
	vault::save_vault(&path, &updated).map_err(err)
}

/// Turns the master password off: identities go back to plain files.
#[tauri::command]
fn vault_disable(app: AppHandle, state: State<'_, AppState>, password: String) -> Result<(), String> {
	let path = vault_file(&app)?;
	let file = vault::load_vault(&path).map_err(err)?.ok_or("the master password is not on")?;
	let key = password_attempt(&state, false, || vault::unlock(&file, &password).map_err(err))?;
	vault::decrypt_identities(&identities_dir(&app)?, &key).map_err(err)?;
	std::fs::remove_file(&path).map_err(err)?;
	lock_vault(&state)?.key = None;
	Ok(())
}

/// Makes an encrypted backup of the identities, protected by the backup password. Returns the file name.
/// The encrypted backup of this user's identities, as file contents.
fn backup_bytes(app: &AppHandle, state: &AppState, backup_password: &str) -> Result<Vec<u8>, String> {
	let guard = lock_vault(state)?;
	let vault_on = vault_file(app)?.exists();
	if vault_on && guard.key.is_none() {
		return Err("the vault is locked".into());
	}
	let bundle = vault::collect_bundle(&identities_dir(app)?, guard.key.as_ref()).map_err(err)?;
	let plain = vault::bundle_bytes(&bundle).map_err(err)?;
	vault::create_backup(backup_password, &plain).map_err(err)
}

fn backup_stamp() -> String {
	let secs = std::time::SystemTime::now()
		.duration_since(std::time::UNIX_EPOCH)
		.map(|d| d.as_secs())
		.unwrap_or(0);
	format!("ava-backup-{secs}.avabackup")
}

#[tauri::command]
fn vault_backup(app: AppHandle, state: State<'_, AppState>, backup_password: String) -> Result<String, String> {
	let data = backup_bytes(&app, &state, &backup_password)?;
	let name = backup_stamp();
	let dir = backups_dir(&app)?;
	std::fs::create_dir_all(&dir).map_err(err)?;
	std::fs::write(dir.join(&name), data).map_err(err)?;
	Ok(name)
}

/// Saves a backup into the Downloads folder, so it can be copied to another computer.
/// Returns the full path of the saved file.
#[tauri::command]
fn vault_export_to_downloads(app: AppHandle, state: State<'_, AppState>, backup_password: String) -> Result<String, String> {
	let data = backup_bytes(&app, &state, &backup_password)?;
	let dir = downloads_dir();
	let path = free_download_path(&dir, &backup_stamp());
	std::fs::write(&path, data).map_err(err)?;
	Ok(path.display().to_string())
}

/// Backup files in the Downloads folder (for importing a backup made on another computer), newest first.
#[tauri::command]
fn vault_list_downloads() -> Result<Vec<String>, String> {
	let mut names: Vec<String> = match std::fs::read_dir(downloads_dir()) {
		Ok(entries) => entries
			.filter_map(|e| e.ok())
			.filter_map(|e| e.file_name().into_string().ok())
			.filter(|n| n.ends_with(".avabackup") && !n.contains(['/', '\\']) && n != ".avabackup")
			.collect(),
		Err(_) => Vec::new(),
	};
	names.sort();
	names.reverse();
	Ok(names)
}

/// The Downloads folder of this user, or the home folder when there is none.
fn downloads_dir() -> PathBuf {
	let home = std::env::var_os("USERPROFILE")
		.or_else(|| std::env::var_os("HOME"))
		.map(PathBuf::from)
		.unwrap_or_else(|| PathBuf::from("."));
	let dir = home.join("Downloads");
	if dir.is_dir() { dir } else { home }
}

/// A path in `dir` that does not exist yet, adding " (2)", " (3)"... before the extension if needed.
fn free_download_path(dir: &std::path::Path, name: &str) -> PathBuf {
	let first = dir.join(name);
	if !first.exists() {
		return first;
	}
	let (stem, ext) = match name.rsplit_once('.') {
		Some((s, e)) => (s.to_owned(), format!(".{e}")),
		None => (name.to_owned(), String::new()),
	};
	(2..).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|p| !p.exists()).unwrap()
}

/// Backup files in the backups folder, newest first.
#[tauri::command]
fn vault_list_backups(app: AppHandle) -> Result<Vec<String>, String> {
	let dir = backups_dir(&app)?;
	let mut names: Vec<String> = match std::fs::read_dir(&dir) {
		Ok(entries) => entries
			.filter_map(|e| e.ok())
			.filter_map(|e| e.file_name().into_string().ok())
			.filter(|n| n.ends_with(".avabackup"))
			.collect(),
		Err(_) => Vec::new(),
	};
	names.sort();
	names.reverse();
	Ok(names)
}

/// Opens a backup and lists the identities that exist both here and in it. Nothing is changed yet.
#[tauri::command]
fn vault_restore_preview(
	app: AppHandle,
	state: State<'_, AppState>,
	file_name: String,
	backup_password: String,
	from_downloads: Option<bool>,
) -> Result<Vec<String>, String> {
	require_unlocked(&app, &state)?;
	let path = if from_downloads == Some(true) {
		download_backup_path(&file_name)?
	} else {
		backup_path(&app, &file_name)?
	};
	let data = std::fs::read(path).map_err(err)?;
	let plain = password_attempt(&state, true, || vault::open_backup(&backup_password, &data).map_err(err))?;
	let bundle = vault::parse_bundle(&plain).map_err(err)?;
	let mut guard = lock_vault(&state)?;
	let VaultState { key, pending_restore, .. } = &mut *guard;
	// The vault could have been locked while the password was being checked.
	if vault_file(&app)?.exists() && key.is_none() {
		return Err("the vault is locked".into());
	}
	let conflicts = vault::conflicts(&bundle, &identities_dir(&app)?, key.as_ref()).map_err(err)?;
	*pending_restore = Some(bundle);
	Ok(conflicts)
}

/// Writes the opened backup. `choices` maps each conflicting identity to "keep" or "backup".
#[tauri::command]
fn vault_restore_apply(
	app: AppHandle,
	state: State<'_, AppState>,
	choices: BTreeMap<String, String>,
) -> Result<usize, String> {
	let mut guard = lock_vault(&state)?;
	// Check before taking the backup, so a locked vault keeps the opened backup for later.
	if vault_file(&app)?.exists() && guard.key.is_none() {
		return Err("the vault is locked".into());
	}
	let VaultState { key, pending_restore, .. } = &mut *guard;
	let bundle = pending_restore.take().ok_or("no backup is open")?;
	let map: BTreeMap<String, Choice> = choices
		.into_iter()
		.map(|(name, v)| (name, if v == "backup" { Choice::UseBackup } else { Choice::Keep }))
		.collect();
	vault::restore(&bundle, &identities_dir(&app)?, key.as_ref(), &map).map_err(err)
}


/// For a forgotten master password: starts a new vault from a backup. The old identity files are
/// moved to a separate folder (not deleted). Returns how many identities were restored.
#[tauri::command]
fn vault_reset_from_backup(
	app: AppHandle,
	state: State<'_, AppState>,
	file_name: String,
	backup_password: String,
	new_password: String,
) -> Result<usize, String> {
	vault::check_password(&new_password).map_err(err)?;
	let data = std::fs::read(backup_path(&app, &file_name)?).map_err(err)?;
	let plain = password_attempt(&state, true, || vault::open_backup(&backup_password, &data).map_err(err))?;
	let bundle = vault::parse_bundle(&plain).map_err(err)?;

	let dir = identities_dir(&app)?;
	if dir.exists() {
		let secs = std::time::SystemTime::now()
			.duration_since(std::time::UNIX_EPOCH)
			.map(|d| d.as_secs())
			.unwrap_or(0);
		let aside = data_dir(&app)?.join(format!("identities-replaced-{secs}"));
		std::fs::rename(&dir, &aside).map_err(err)?;
	}
	let (file, key) = vault::create(&new_password).map_err(err)?;
	vault::save_vault(&vault_file(&app)?, &file).map_err(err)?;
	let restored = vault::restore(&bundle, &dir, Some(&key), &BTreeMap::new()).map_err(err)?;
	lock_vault(&state)?.key = Some(key);
	Ok(restored)
}


/// Adds or removes the push-to-talk key for the whole system.
///
/// The key is only taken from other programs while this window does not have the focus,
/// so the same key still types normally in the chat and in the settings here.
/// Windows does not register it at all: there the key is only watched (`talk_key`).
#[cfg(not(windows))]
fn apply_global_ptt(app: &AppHandle, key: &Shortcut, register: bool) -> Result<(), String> {
	let shortcuts = app.global_shortcut();
	if register {
		shortcuts.register(key.clone()).map_err(|e| e.to_string())
	} else {
		shortcuts.unregister(key.clone()).map_err(|e| e.to_string())
	}
}

/// Chooses the push-to-talk key (`None` removes it). The code is a key name such as "KeyV".
///
/// On Windows the key is only watched, never taken from other programs, so the same key
/// still types here and keeps working in games and other programs.
#[tauri::command]
fn ptt_set_key(app: AppHandle, state: State<'_, AppState>, code: Option<String>) -> Result<(), String> {
	#[cfg(windows)]
	{
		let _ = &app;
		if let Some(text) = code.as_deref() {
			if talk_key::key_for_code(text).is_none() {
				return Err(format!("{text} cannot be watched as the talk key"));
			}
		}
		state.talk_key.set_key(code.as_deref().and_then(talk_key::key_for_code));
		Ok(())
	}
	#[cfg(not(windows))]
	{
		let next = match code.as_deref() {
			Some(text) => Some(text.parse::<Shortcut>().map_err(|e| e.to_string())?),
			None => None,
		};
		let focused = state.window_focused.load(Ordering::Relaxed);
		let mut current = state.ptt_key.lock().map_err(|_| "push-to-talk key is busy".to_string())?;
		let previous = current.take();
		if let Some(old) = previous.as_ref() {
			let _ = apply_global_ptt(&app, old, false);
		}
		let Some(key) = next else {
			return Ok(());
		};
		// While the window has the focus the UI reads the key itself, so it is left alone
		// and the letter is typed as usual. It is taken system-wide again when focus leaves.
		if !focused {
			if let Err(e) = apply_global_ptt(&app, &key, true) {
				// A refused key must not leave push-to-talk without a key: put the old one back.
				*current = previous;
				if let Some(old) = current.as_ref() {
					let _ = apply_global_ptt(&app, old, true);
				}
				return Err(e);
			}
		}
		*current = Some(key);
		Ok(())
	}
}

/// Where the running copy listens for push-to-talk messages from key binds.
#[cfg(unix)]
fn ptt_socket_path() -> std::path::PathBuf {
	let dir = std::env::var_os("XDG_RUNTIME_DIR")
		.map(std::path::PathBuf::from)
		.unwrap_or_else(std::env::temp_dir);
	dir.join("ava-ptt.sock")
}

/// Sends one push-to-talk press or release to the running copy. Returns the exit code.
#[cfg(unix)]
fn ptt_send(down: bool) -> i32 {
	use std::io::Write;
	let msg: &[u8] = if down { b"down\n" } else { b"up\n" };
	match std::os::unix::net::UnixStream::connect(ptt_socket_path()) {
		Ok(mut stream) => match stream.write_all(msg) {
			Ok(()) => 0,
			Err(e) => {
				eprintln!("ava is not answering: {e}");
				1
			}
		},
		Err(_) => {
			eprintln!("ava is not running");
			1
		}
	}
}

/// Listens for key-bind messages from `ptt_send` and passes them to the frontend
/// the same way the global key does.
#[cfg(unix)]
fn start_ptt_listener(app: AppHandle) {
	use std::io::{BufRead, BufReader};
	let path = ptt_socket_path();
	// Remove a socket left by a previous run. Errors are fine: the bind below reports them.
	let _ = std::fs::remove_file(&path);
	let listener = match std::os::unix::net::UnixListener::bind(&path) {
		Ok(l) => l,
		Err(e) => {
			eprintln!("push-to-talk key binds unavailable: {e}");
			return;
		}
	};
	std::thread::spawn(move || {
		for stream in listener.incoming().flatten() {
			for line in BufReader::new(stream).lines().map_while(Result::ok) {
				match line.trim() {
					"down" => {
						let _ = app.emit("ptt-global", true);
					}
					"up" => {
						let _ = app.emit("ptt-global", false);
					}
					_ => {}
				}
			}
		}
	});
}

fn main() {
	// `ava --ptt-down` / `ava --ptt-up`: sent by a Wayland compositor key bind (for example
	// Hyprland `bind` and `bindr`). Pass the press to the running copy and exit at once.
	#[cfg(unix)]
	{
		if let Some(code) = std::env::args().skip(1).find_map(|a| match a.as_str() {
			"--ptt-down" => Some(ptt_send(true)),
			"--ptt-up" => Some(ptt_send(false)),
			_ => None,
		}) {
			std::process::exit(code);
		}
	}
	tauri::Builder::default()
		.plugin(tauri_plugin_updater::Builder::new().build())
		.plugin(tauri_plugin_process::init())
		.plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
		// Push-to-talk key that works while another program has the focus.
		// The frontend turns the press and release into a voice send.
		.plugin(
			tauri_plugin_global_shortcut::Builder::new()
				.with_handler(|app, shortcut, event| {
					// The overlay key shows or hides the overlay and is not a talk key.
					if overlay::on_shortcut(app, shortcut, event.state()) {
						return;
					}
					let down = event.state() == ShortcutState::Pressed;
					let _ = app.emit("ptt-global", down);
				})
				.build(),
		)
		.manage(AppState::default())
		.setup(|app| {
			// A missing tray must not stop the app from starting, so a failure is only logged.
			if let Err(e) = build_tray(app) {
				eprintln!("tray icon unavailable: {e}");
			}
			#[cfg(unix)]
			start_ptt_listener(app.handle().clone());
			#[cfg(not(windows))]
			{
				let focused = app
					.get_webview_window("main")
					.and_then(|w| w.is_focused().ok())
					.unwrap_or(true);
				app.state::<AppState>().window_focused.store(focused, Ordering::Relaxed);
			}
			// Windows: watch the talk key instead of taking it, so it keeps typing.
			#[cfg(windows)]
			{
				let handle = app.handle().clone();
				let talk = app.state::<AppState>().talk_key.clone();
				talk_key::start(talk, move |down| {
					let _ = handle.emit("ptt-global", down);
				});
			}
			Ok(())
		})
		.on_window_event(|window, event| {
			// The talk key is registered system-wide only while this window is in the
			// background; with the focus the page reads the key, so it still types.
			// Windows watches the key instead, so there the focus changes nothing.
			#[cfg(not(windows))]
			{
				if let WindowEvent::Focused(focused) = event {
					let app = window.app_handle();
					let state = app.state::<AppState>();
					state.window_focused.store(*focused, Ordering::Relaxed);
					let key = state.ptt_key.lock().ok().and_then(|k| k.clone());
					if let Some(key) = key {
						let _ = apply_global_ptt(app, &key, !*focused);
					}
				}
			}
			if let WindowEvent::CloseRequested { api, .. } = event {
				let to_tray = window
					.app_handle()
					.state::<AppState>()
					.close_to_tray
					.load(Ordering::Relaxed);
				if to_tray {
					api.prevent_close();
					let _ = window.hide();
				}
			}
		})
		.invoke_handler(tauri::generate_handler![
			connect_server,
			query_run,
			ptt_set_key,
			overlay::overlay_set_enabled,
			overlay::overlay_set_hotkey,
			send_action,
			list_audio_devices,
			append_log,
			open_logs_dir,
			set_autostart,
			set_close_to_tray,
			tray_set_style,
			vault_status,
			background_get,
			fonts_list,
			font_read,
			font_add,
			font_remove,
			background_set,
			background_clear,
			vault_enable,
			vault_unlock,
			vault_lock,
			vault_change_password,
			vault_disable,
			vault_backup,
			vault_list_backups,
			vault_restore_preview,
			vault_export_to_downloads,
			vault_list_downloads,
			vault_restore_apply,
			vault_reset_from_backup
		])
		.build(tauri::generate_context!())
		.expect("error while building Hamseda")
		.run(|app, event| {
			// Quitting (window close, tray "Exit", system shutdown) must leave the servers properly,
			// or each server keeps our client listed until its timeout.
			if let tauri::RunEvent::Exit = event {
				disconnect_all(app);
			}
		});
}

/// Asks every running session to disconnect and gives the packets a moment to go out.
fn disconnect_all(app: &AppHandle) {
	let state = app.state::<AppState>();
	let Ok(mut sessions) = state.sessions.lock() else { return };
	if sessions.is_empty() {
		return;
	}
	for (_, session) in sessions.drain() {
		let _ = session.handle.actions.send(Action::Disconnect);
	}
	drop(sessions);
	// The session task itself waits up to 2 seconds for the packet; stay a little shorter than that.
	std::thread::sleep(Duration::from_millis(1500));
}

#[cfg(test)]
mod background_tests {
	use super::check_background;

	#[test]
	fn keeps_jpeg_only_and_within_the_size_limit() {
		assert!(check_background(&[0xFF, 0xD8, 0xFF, 0xE0, 0x00]).is_ok());
		assert!(check_background(&[0x89, b'P', b'N', b'G']).is_err(), "PNG is not stored");
		assert!(check_background(&[]).is_err(), "empty is not a picture");
		let big = vec![0xFFu8; super::BACKGROUND_MAX_BYTES + 1];
		assert!(check_background(&big).is_err(), "over 15 MB is refused");
	}
}

#[cfg(test)]
mod font_tests {
	use super::{check_font, safe_font_name};

	#[test]
	fn accepts_font_files_and_plain_names_only() {
		assert!(check_font(&[0x00, 0x01, 0x00, 0x00, 0x00]).is_ok());
		assert!(check_font(b"OTTO....").is_ok());
		assert!(check_font(b"wOF2....").is_ok());
		assert!(check_font(b"\x89PNG").is_err(), "a picture is not a font");
		assert!(check_font(&[]).is_err(), "empty is not a font");
		assert!(safe_font_name("Shabnam.ttf").is_ok());
		assert!(safe_font_name("../evil.ttf").is_err(), "no folders in names");
		assert!(safe_font_name("a/b.ttf").is_err(), "no folders in names");
		assert!(safe_font_name(".hidden.ttf").is_err(), "no hidden files");
		assert!(safe_font_name("notes.exe").is_err(), "only font extensions");
	}
}
