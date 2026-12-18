// Desktop-only settings that the Rust side applies: starting with Windows and closing to the tray.
import { invoke } from '@tauri-apps/api/core';

const IS_TAURI = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export function setAutostart(on: boolean): void {
  if (IS_TAURI) invoke('set_autostart', { on }).catch(() => {});
}

export function setCloseToTray(on: boolean): void {
  if (IS_TAURI) invoke('set_close_to_tray', { on }).catch(() => {});
}
