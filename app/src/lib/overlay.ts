// Game overlay: the settings, the key combo, and the people list it shows.
import type { ServerState } from '../types';

/** The main window sends the list to the overlay window with this event. */
export const OVERLAY_EVENT = 'overlay:state';
/** The overlay window asks for the list when it starts. */
export const OVERLAY_READY = 'overlay:ready';
const STORAGE_KEY = 'hamseda.overlay';
const CHANGED = 'hamseda-overlay-changed';

export interface OverlaySettings {
  enabled: boolean;
  /** Key combo such as "Ctrl+Shift+KeyO", or null when no key is set. */
  combo: string | null;
}

export interface OverlayPerson {
  id: number;
  name: string;
  talking: boolean;
  muted: boolean;
  self: boolean;
}

export interface OverlayState {
  server: string;
  channel: string;
  people: OverlayPerson[];
}

const OFF: OverlaySettings = { enabled: false, combo: null };

export function loadOverlaySettings(): OverlaySettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return OFF;
    const v = JSON.parse(raw) as Partial<OverlaySettings>;
    return {
      enabled: v.enabled === true,
      combo: typeof v.combo === 'string' && v.combo ? v.combo : null,
    };
  } catch {
    return OFF;
  }
}

export function saveOverlaySettings(s: OverlaySettings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // Storage can be blocked; the choice then lasts until the app closes.
  }
  window.dispatchEvent(new Event(CHANGED));
}

/** Calls `onChange` when the settings are saved, in this window. */
export function onOverlaySettingsChange(onChange: () => void): () => void {
  window.addEventListener(CHANGED, onChange);
  return () => window.removeEventListener(CHANGED, onChange);
}

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'OS']);

/**
 * Builds a combo from a key press, e.g. "Ctrl+Shift+KeyO". Returns null while only a
 * modifier is held, and when no Ctrl, Alt, Shift or Windows key is held: the app refuses plain keys.
 */
export function comboFromEvent(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key) || !e.code) return null;
  const mods: string[] = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Super');
  if (mods.length === 0) return null;
  return [...mods, e.code].join('+');
}

/** A short label for a combo, e.g. "Ctrl + Shift + O". */
export function comboLabel(combo: string): string {
  return combo
    .split('+')
    .map((p) => p.replace(/^Key(?=[A-Z]$)/, '').replace(/^Digit(?=\d$)/, ''))
    .join(' + ');
}

/**
 * Turns the connected server's snapshot into the overlay list: the channel you are in
 * and everyone in it. Returns null when no server is connected.
 */
export function buildOverlayState(servers: Record<string, ServerState>): OverlayState | null {
  const online = Object.values(servers).find((s) => s.status === 'connected' && s.snapshot);
  const snap = online?.snapshot;
  if (!online || !snap) return null;
  const me = snap.clients.find((c) => c.id === snap.selfId);
  const channelId = me?.channelId;
  const channel = channelId === undefined ? undefined : snap.channels.find((c) => c.id === channelId);
  const people = snap.clients
    .filter((c) => channelId !== undefined && c.channelId === channelId && !c.isQuery)
    .map((c) => ({
      id: c.id,
      name: c.nickname,
      talking: !!c.talking,
      muted: !!c.inputMuted,
      self: c.id === snap.selfId,
    }));
  return { server: snap.server.name, channel: channel?.name ?? '', people };
}
