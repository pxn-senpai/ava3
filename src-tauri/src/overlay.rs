//! Game overlay: a small window above other programs that lists the people in your channel.
//!
//! The window is a second webview that loads the same app with `?overlay=1`. It is always
//! on top, has no frame, never takes the focus, and lets every click pass through to the game.
//! Its list comes from the main window, which sends the state on every change.

use std::str::FromStr;

use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::AppState;

/// The window label. The capability file `overlay.json` names this label too.
pub const LABEL: &str = "overlay";

/// Turns a combo such as "Ctrl+Shift+KeyO" into a shortcut.
///
/// A plain key is refused: the overlay key is taken from other programs system-wide,
/// so it must have Ctrl, Alt, Shift or the Windows key held with it, which keeps a plain
/// letter from being stolen from the chat or from a game.
pub fn parse_combo(combo: &str) -> Result<Shortcut, String> {
	let parts: Vec<&str> = combo.split('+').map(str::trim).filter(|p| !p.is_empty()).collect();
	let (key, mods) = parts.split_last().ok_or_else(|| "empty overlay key".to_string())?;
	let has_modifier = mods.iter().any(|m| {
		matches!(
			m.to_ascii_lowercase().as_str(),
			"ctrl" | "control" | "alt" | "shift" | "super" | "meta" | "cmd" | "command"
		)
	});
	if !has_modifier {
		return Err("overlay key needs Ctrl, Alt or Shift".to_string());
	}
	Shortcut::from_str(&parts.join("+")).map_err(|e| format!("bad overlay key {key}: {e}"))
}

/// True when a global shortcut press is the overlay key rather than the push-to-talk key.
pub fn is_overlay_key(app: &AppHandle, shortcut: &Shortcut) -> bool {
	let state = app.state::<AppState>();
	let matched = state
		.overlay_key
		.lock()
		.map(|k| k.as_ref() == Some(shortcut))
		.unwrap_or(false);
	matched
}

/// Shows or hides the overlay. The window is created the first time it is shown.
pub fn show(app: &AppHandle, on: bool) -> Result<(), String> {
	if let Some(window) = app.get_webview_window(LABEL) {
		if on {
			window.show().map_err(|e| e.to_string())?;
		} else {
			window.hide().map_err(|e| e.to_string())?;
		}
		return Ok(());
	}
	if !on {
		return Ok(());
	}
	let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html?overlay=1".into()))
		.title("ava overlay")
		.inner_size(260.0, 420.0)
		.position(24.0, 96.0)
		.transparent(true)
		.decorations(false)
		.shadow(false)
		.always_on_top(true)
		.skip_taskbar(true)
		.resizable(false)
		.focusable(false)
		.build()
		.map_err(|e| e.to_string())?;
	// Clicks go through to the program underneath, so the overlay never blocks the game.
	window.set_ignore_cursor_events(true).map_err(|e| e.to_string())?;
	Ok(())
}

/// Flips the overlay between shown and hidden, for the overlay key.
pub fn toggle(app: &AppHandle) {
	let visible = app
		.get_webview_window(LABEL)
		.and_then(|w| w.is_visible().ok())
		.unwrap_or(false);
	if show(app, !visible).is_ok() {
		let _ = app.emit("overlay-visible", !visible);
	}
}

/// Called by the global shortcut handler. Only the press counts, not the release.
pub fn on_shortcut(app: &AppHandle, shortcut: &Shortcut, state: ShortcutState) -> bool {
	if !is_overlay_key(app, shortcut) {
		return false;
	}
	if state == ShortcutState::Pressed {
		toggle(app);
	}
	true
}

/// Shows or hides the overlay window (the settings switch).
#[tauri::command]
pub fn overlay_set_enabled(app: AppHandle, on: bool) -> Result<(), String> {
	show(&app, on)
}

/// Sets the overlay key. `None` removes it. A key that cannot be used is reported, and the old one stays.
#[tauri::command]
pub fn overlay_set_hotkey(app: AppHandle, state: State<'_, AppState>, combo: Option<String>) -> Result<(), String> {
	let next = match combo.as_deref() {
		Some(c) if !c.trim().is_empty() => Some(parse_combo(c)?),
		_ => None,
	};
	let mut current = state.overlay_key.lock().map_err(|_| "overlay key is busy".to_string())?;
	let shortcuts = app.global_shortcut();
	if let Some(new) = next.clone() {
		if current.as_ref() != Some(&new) {
			shortcuts.register(new.clone()).map_err(|e| e.to_string())?;
		}
	}
	if let Some(old) = current.take() {
		if next.as_ref() != Some(&old) {
			let _ = shortcuts.unregister(old);
		}
	}
	*current = next;
	Ok(())
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn plain_key_is_refused() {
		assert!(parse_combo("KeyO").is_err());
		assert!(parse_combo("").is_err());
	}

	#[test]
	fn combo_with_a_modifier_parses() {
		assert!(parse_combo("Ctrl+Shift+KeyO").is_ok());
		assert!(parse_combo("Alt+Digit1").is_ok());
		assert!(parse_combo("Control+F9").is_ok());
	}

	#[test]
	fn unknown_key_name_is_refused() {
		assert!(parse_combo("Ctrl+NotAKey").is_err());
	}
}
