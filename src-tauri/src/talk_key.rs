//! Push-to-talk on Windows, without taking the key from other programs.
//!
//! A registered global shortcut belongs to this app alone: the key is swallowed
//! everywhere, so a talk key like V can no longer be typed and never reaches a game.
//! This module only watches instead. The low-level keyboard hook sees the key and
//! passes it on, so holding it talks while the key keeps working in every program.

use rdev::{listen, EventType, Key};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// The talk key the user chose, and the state of the keys around it.
#[derive(Default)]
pub struct TalkKey {
	key: Mutex<Option<Key>>,
	/// Whether the talk key is held, so a repeat does not send the press again.
	held: AtomicBool,
	ctrl: AtomicBool,
	shift: AtomicBool,
	alt: AtomicBool,
}

impl TalkKey {
	/// Chooses the key to watch (`None` stops watching).
	pub fn set_key(&self, key: Option<Key>) {
		if let Ok(mut current) = self.key.lock() {
			*current = key;
		}
		self.held.store(false, Ordering::SeqCst);
	}

	fn key(&self) -> Option<Key> {
		self.key.lock().ok().and_then(|current| *current)
	}

	fn modifiers_down(&self) -> bool {
		self.ctrl.load(Ordering::SeqCst)
			|| self.shift.load(Ordering::SeqCst)
			|| self.alt.load(Ordering::SeqCst)
	}

	fn is_modifier(key: &Key) -> bool {
		matches!(
			key,
			Key::ControlLeft | Key::ControlRight | Key::ShiftLeft | Key::ShiftRight | Key::Alt | Key::AltGr
		)
	}

	fn set_modifier(&self, key: &Key, down: bool) {
		let flag = match key {
			Key::ControlLeft | Key::ControlRight => &self.ctrl,
			Key::ShiftLeft | Key::ShiftRight => &self.shift,
			Key::Alt | Key::AltGr => &self.alt,
			_ => return,
		};
		flag.store(down, Ordering::SeqCst);
	}
}

/// The key a `KeyboardEvent.code` name stands for ("KeyV", "F10", "Numpad0").
pub fn key_for_code(code: &str) -> Option<Key> {
	Some(match code {
		"KeyA" => Key::KeyA,
		"KeyB" => Key::KeyB,
		"KeyC" => Key::KeyC,
		"KeyD" => Key::KeyD,
		"KeyE" => Key::KeyE,
		"KeyF" => Key::KeyF,
		"KeyG" => Key::KeyG,
		"KeyH" => Key::KeyH,
		"KeyI" => Key::KeyI,
		"KeyJ" => Key::KeyJ,
		"KeyK" => Key::KeyK,
		"KeyL" => Key::KeyL,
		"KeyM" => Key::KeyM,
		"KeyN" => Key::KeyN,
		"KeyO" => Key::KeyO,
		"KeyP" => Key::KeyP,
		"KeyQ" => Key::KeyQ,
		"KeyR" => Key::KeyR,
		"KeyS" => Key::KeyS,
		"KeyT" => Key::KeyT,
		"KeyU" => Key::KeyU,
		"KeyV" => Key::KeyV,
		"KeyW" => Key::KeyW,
		"KeyX" => Key::KeyX,
		"KeyY" => Key::KeyY,
		"KeyZ" => Key::KeyZ,
		"Digit0" => Key::Num0,
		"Digit1" => Key::Num1,
		"Digit2" => Key::Num2,
		"Digit3" => Key::Num3,
		"Digit4" => Key::Num4,
		"Digit5" => Key::Num5,
		"Digit6" => Key::Num6,
		"Digit7" => Key::Num7,
		"Digit8" => Key::Num8,
		"Digit9" => Key::Num9,
		"F1" => Key::F1,
		"F2" => Key::F2,
		"F3" => Key::F3,
		"F4" => Key::F4,
		"F5" => Key::F5,
		"F6" => Key::F6,
		"F7" => Key::F7,
		"F8" => Key::F8,
		"F9" => Key::F9,
		"F10" => Key::F10,
		"F11" => Key::F11,
		"F12" => Key::F12,
		"Numpad0" => Key::Kp0,
		"Numpad1" => Key::Kp1,
		"Numpad2" => Key::Kp2,
		"Numpad3" => Key::Kp3,
		"Numpad4" => Key::Kp4,
		"Numpad5" => Key::Kp5,
		"Numpad6" => Key::Kp6,
		"Numpad7" => Key::Kp7,
		"Numpad8" => Key::Kp8,
		"Numpad9" => Key::Kp9,
		"Backquote" => Key::BackQuote,
		"Minus" => Key::Minus,
		"Equal" => Key::Equal,
		"BracketLeft" => Key::LeftBracket,
		"BracketRight" => Key::RightBracket,
		"Backslash" => Key::BackSlash,
		"Semicolon" => Key::SemiColon,
		"Quote" => Key::Quote,
		"Comma" => Key::Comma,
		"Period" => Key::Dot,
		"Slash" => Key::Slash,
		"Space" => Key::Space,
		"Tab" => Key::Tab,
		"Enter" => Key::Return,
		"Insert" => Key::Insert,
		"Delete" => Key::Delete,
		"Home" => Key::Home,
		"End" => Key::End,
		"PageUp" => Key::PageUp,
		"PageDown" => Key::PageDown,
		"ArrowUp" => Key::UpArrow,
		"ArrowDown" => Key::DownArrow,
		"ArrowLeft" => Key::LeftArrow,
		"ArrowRight" => Key::RightArrow,
		_ => return None,
	})
}

/// Starts watching on its own thread.
///
/// `emit` is called with the state of the talk key (`true` while it is held) and only
/// when that state changes.
pub fn start<F>(state: Arc<TalkKey>, emit: F)
where
	F: Fn(bool) + Send + Sync + 'static,
{
	let emit = Arc::new(emit);
	std::thread::spawn(move || {
		let watch = state;
		let send = emit;
		let result = listen(move |event| match event.event_type {
			EventType::KeyPress(key) => {
				if TalkKey::is_modifier(&key) {
					watch.set_modifier(&key, true);
					return;
				}
				// A key pressed with Ctrl, Shift or Alt is a shortcut, not talking.
				if watch.modifiers_down() {
					return;
				}
				let Some(chosen) = watch.key() else {
					return;
				};
				if chosen == key && !watch.held.swap(true, Ordering::SeqCst) {
					send(true);
				}
			}
			EventType::KeyRelease(key) => {
				if TalkKey::is_modifier(&key) {
					watch.set_modifier(&key, false);
					return;
				}
				let Some(chosen) = watch.key() else {
					return;
				};
				if chosen == key && watch.held.swap(false, Ordering::SeqCst) {
					send(false);
				}
			}
			_ => {}
		});
		if let Err(e) = result {
			eprintln!("talk key listener stopped: {e:?}");
		}
	});
}
