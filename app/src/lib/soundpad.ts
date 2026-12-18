// Sound pad clips: WAV files kept in this browser (localStorage). Each clip is played to the channel.

export type PadClip = { id: string; name: string; seconds: number; data: string };

const KEY = 'hamseda.soundpad';
export const PAD_MAX_CLIPS = 12;
export const PAD_MAX_FILE_BYTES = 700 * 1024;

function read(): PadClip[] {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as PadClip[]) : [];
    return Array.isArray(list) ? list.filter((c) => c && typeof c.data === 'string') : [];
  } catch {
    return [];
  }
}

function write(list: PadClip[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

export function loadPads(): PadClip[] {
  return read();
}

// Reads the length of a WAV file from its header, in seconds (0 when unknown).
export function wavSeconds(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 44 || String.fromCharCode(...bytes.slice(0, 4)) !== 'RIFF') return 0;
  let at = 12;
  let byteRate = 0;
  let dataSize = 0;
  while (at + 8 <= bytes.length) {
    const id = String.fromCharCode(...bytes.slice(at, at + 4));
    const size = view.getUint32(at + 4, true);
    if (id === 'fmt ') byteRate = view.getUint32(at + 16, true);
    if (id === 'data') dataSize = size;
    at += 8 + size + (size & 1);
  }
  return byteRate > 0 ? dataSize / byteRate : 0;
}

export async function addPad(file: File): Promise<{ ok: true; clip: PadClip } | { ok: false; reason: 'big' | 'full' | 'save' | 'type' }> {
  if (!/\.wav$/i.test(file.name)) return { ok: false, reason: 'type' };
  if (file.size > PAD_MAX_FILE_BYTES) return { ok: false, reason: 'big' };
  const list = read();
  if (list.length >= PAD_MAX_CLIPS) return { ok: false, reason: 'full' };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const url = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.readAsDataURL(file);
  });
  const clip: PadClip = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: file.name.replace(/\.wav$/i, ''),
    seconds: Math.round(wavSeconds(bytes) * 10) / 10,
    data: url.split(',')[1] ?? '',
  };
  if (!write([...list, clip])) return { ok: false, reason: 'save' };
  return { ok: true, clip };
}

export function removePad(id: string): PadClip[] {
  const list = read().filter((c) => c.id !== id);
  write(list);
  return list;
}
