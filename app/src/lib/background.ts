import { invoke } from '@tauri-apps/api/core';

/** Largest picture we keep, in bytes. */
export const BG_MAX_BYTES = 15 * 1024 * 1024;
/** Pictures are made smaller than this on their longest side, to keep the app light. */
const MAX_SIDE = 2560;
const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp'];

export type BackgroundError = 'type' | 'size' | 'failed';

export class BackgroundFailure extends Error {
  code: BackgroundError;
  constructor(code: BackgroundError) {
    super(code);
    this.code = code;
  }
}

/** Reads a picked file and returns it as a JPEG no larger than MAX_SIDE. */
async function toJpeg(file: File): Promise<Uint8Array> {
  if (!ACCEPTED.includes(file.type)) throw new BackgroundFailure('type');
  if (file.size > BG_MAX_BYTES) throw new BackgroundFailure('size');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new BackgroundFailure('failed');
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new BackgroundFailure('failed');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  if (!blob) throw new BackgroundFailure('failed');
  return new Uint8Array(await blob.arrayBuffer());
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** Which place a picture is for: the home screen, or the inside of a server. */
export type BackgroundSlot = 'home' | 'server';

/** Resizes the picked picture, stores it on this computer, and returns it as a data URL to show. */
export async function saveBackground(file: File, slot: BackgroundSlot = 'home'): Promise<string> {
  const jpeg = await toJpeg(file);
  if (jpeg.length > BG_MAX_BYTES) throw new BackgroundFailure('size');
  const data = toBase64(jpeg);
  try {
    await invoke('background_set', { data, slot });
  } catch {
    throw new BackgroundFailure('failed');
  }
  return `data:image/jpeg;base64,${data}`;
}

/** The stored picture as a data URL, or null when none is set (or outside the desktop app). */
export async function loadBackground(slot: BackgroundSlot = 'home'): Promise<string | null> {
  try {
    return (await invoke<string | null>('background_get', { slot })) ?? null;
  } catch {
    return null;
  }
}

export async function removeBackground(slot: BackgroundSlot = 'home'): Promise<void> {
  try {
    await invoke('background_clear', { slot });
  } catch {
    /* nothing to remove */
  }
}
