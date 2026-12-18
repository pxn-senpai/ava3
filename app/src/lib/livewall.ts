/** Live wallpapers: a short video kept in IndexedDB on this computer, one per place (home or server). */

const DB_NAME = 'ava-wallpaper';
const STORE = 'videos';
export const LIVE_CHANGED = 'ava-live-wallpaper-changed';

export type LiveSlot = 'home' | 'server';
export type LiveError = 'type' | 'failed';

/** Checks that this computer's player can open the file, by loading it once. Any format the player accepts works. */
function canPlay(file: File): Promise<boolean> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    const done = (ok: boolean) => {
      clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), 8000);
    video.onloadeddata = () => done(video.videoWidth > 0);
    video.onerror = () => done(false);
    video.src = url;
  });
}

export class LiveFailure extends Error {
  code: LiveError;
  constructor(code: LiveError) {
    super(code);
    this.code = code;
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

/** Stores a picked video for one place. Any format this computer can play is kept; there is no size limit. */
export async function saveLive(file: File, slot: LiveSlot): Promise<void> {
  if (!file.type.startsWith('video/') && file.type !== '') throw new LiveFailure('type');
  if (!(await canPlay(file))) throw new LiveFailure('type');
  try {
    await run('readwrite', (s) => s.put(file, slot));
  } catch {
    throw new LiveFailure('failed');
  }
  window.dispatchEvent(new Event(LIVE_CHANGED));
}

/** The stored video for one place, or null. Never throws. */
export async function loadLive(slot: LiveSlot): Promise<Blob | null> {
  try {
    const blob = await run<Blob | undefined>('readonly', (s) => s.get(slot));
    return blob ?? null;
  } catch {
    return null;
  }
}

export async function clearLive(slot: LiveSlot): Promise<void> {
  try {
    await run('readwrite', (s) => s.delete(slot));
  } catch {
    /* nothing stored is fine */
  }
  window.dispatchEvent(new Event(LIVE_CHANGED));
}
