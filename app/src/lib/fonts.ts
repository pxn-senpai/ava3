import { invoke } from '@tauri-apps/api/core';

/** Largest custom font we accept, in bytes. Must match the limit in the desktop app. */
export const FONT_MAX_BYTES = 10 * 1024 * 1024;
const EXTENSIONS = ['.ttf', '.otf', '.woff', '.woff2'];

export type FontError = 'type' | 'size' | 'exists' | 'failed';

export class FontFailure extends Error {
  code: FontError;
  constructor(code: FontError) {
    super(code);
    this.code = code;
  }
}

/** Loaded custom fonts, by stored file name, so they can be removed again. */
const loaded = new Map<string, FontFace>();

/** The CSS family name a custom font is registered under. */
export function customFamily(name: string): string {
  return `ava-custom-${name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]/g, '-')}`;
}

function bytesFromBase64(data: string): ArrayBuffer {
  const bin = atob(data);
  const buffer = new ArrayBuffer(bin.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return buffer;
}

function base64FromBytes(bytes: Uint8Array): string {
  let bin = '';
  // Chunked, so a large font does not overflow the call stack.
  for (let i = 0; i < bytes.length; i += 32 * 1024) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 32 * 1024));
  }
  return btoa(bin);
}

/** Registers one stored font with the page. */
async function register(name: string): Promise<void> {
  if (loaded.has(name)) return;
  const data = await invoke<string>('font_read', { name });
  const face = new FontFace(customFamily(name), bytesFromBase64(data));
  await face.load();
  document.fonts.add(face);
  loaded.set(name, face);
}

/** Loads every custom font the user added. Called once when the app starts. */
export async function loadCustomFonts(): Promise<void> {
  const names = await invoke<string[]>('fonts_list');
  for (const name of names) {
    try {
      await register(name);
    } catch {
      // A broken file must not stop the others from loading.
    }
  }
}

/** Stores a font the user picked and registers it. Returns the stored file name. */
export async function addCustomFont(file: File): Promise<string> {
  const lower = file.name.toLowerCase();
  if (!EXTENSIONS.some((e) => lower.endsWith(e))) throw new FontFailure('type');
  if (file.size > FONT_MAX_BYTES) throw new FontFailure('size');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let name: string;
  try {
    name = await invoke<string>('font_add', { name: file.name, data: base64FromBytes(bytes) });
  } catch (e) {
    const code = String(e);
    if (code === 'type' || code === 'size' || code === 'exists') throw new FontFailure(code);
    throw new FontFailure('failed');
  }
  await register(name);
  return name;
}

/** Removes a custom font from the app and from the page. */
export async function removeCustomFont(name: string): Promise<void> {
  await invoke('font_remove', { name });
  const face = loaded.get(name);
  if (face) document.fonts.delete(face);
  loaded.delete(name);
}
