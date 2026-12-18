// Shared state for screen sharing in the UI. One share at a time, in one room
// (a server + channel pair). The UI reads it with useScreenShare().
import { useSyncExternalStore } from 'react';
import { ScreenSharer, ScreenViewer } from './screenshare';

export type ShareMode = 'idle' | 'starting' | 'sharing' | 'watching';

export interface ShareState {
	mode: ShareMode;
	room: string | null;
	/** The screen picture: a preview when sharing, the received video when watching. */
	stream: MediaStream | null;
	viewers: number;
	/** A short code the UI translates: see ShareErrorKey below. */
	error: ShareErrorKey | null;
}

export type ShareErrorKey = 'noServer' | 'cancelled' | 'full' | 'taken' | 'nobody' | 'connection';

// The relay address comes from Settings (see shareRelay). A build can also carry a default one.
export const DEFAULT_SIGNAL_URL: string = (import.meta.env.VITE_SIGNAL_URL as string | undefined) ?? '';

let state: ShareState = { mode: 'idle', room: null, stream: null, viewers: 0, error: null };
let sharer: ScreenSharer | null = null;
let viewer: ScreenViewer | null = null;
const listeners = new Set<() => void>();

function set(patch: Partial<ShareState>) {
	state = { ...state, ...patch };
	listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** Maps a server message to a short key the UI can translate. */
function keyFor(message: string): ShareErrorKey {
	if (message.includes('full')) return 'full';
	if (message.includes('already sharing')) return 'taken';
	if (message.includes('nobody')) return 'nobody';
	return 'connection';
}

function stopSharer() {
	sharer?.stop();
	sharer = null;
}

function stopViewer() {
	viewer?.stop();
	viewer = null;
}

export function stopShare() {
	stopSharer();
	stopViewer();
	set({ mode: 'idle', room: null, stream: null, viewers: 0, error: null });
}

export async function startShare(room: string, signalUrl: string): Promise<void> {
	if (!signalUrl) return set({ error: 'noServer' });
	stopShare();
	const peerId = crypto.randomUUID();
	const next = new ScreenSharer({
		signalUrl,
		room,
		peerId,
		callbacks: {
			onViewerCount: (viewers) => set({ viewers }),
			onError: (message) => set({ error: keyFor(message) }),
		},
	});
	sharer = next;
	set({ mode: 'starting', room, error: null });
	try {
		await next.start();
		set({ mode: 'sharing', stream: next.previewStream });
	} catch (err) {
		// The user closed the screen picker, or the signalling server is unreachable.
		const cancelled = err instanceof DOMException && err.name === 'NotAllowedError';
		stopSharer();
		set({ mode: 'idle', room: null, error: cancelled ? 'cancelled' : 'connection' });
	}
}

export async function watchShare(room: string, signalUrl: string): Promise<void> {
	if (!signalUrl) return set({ error: 'noServer' });
	stopShare();
	const peerId = crypto.randomUUID();
	const next = new ScreenViewer({
		signalUrl,
		room,
		peerId,
		callbacks: {
			onStream: (stream) => set({ mode: 'watching', stream, error: null }),
			onError: (message) => set({ error: keyFor(message) }),
			onEnded: () => stopShare(),
		},
	});
	viewer = next;
	set({ mode: 'watching', room, error: null });
	try {
		await next.start();
	} catch {
		stopViewer();
		set({ mode: 'idle', room: null, error: 'connection' });
	}
}

export function isShareConfigured(signalUrl: string): boolean {
	return signalUrl.trim() !== '';
}

export function useScreenShare(): ShareState {
	return useSyncExternalStore(subscribe, () => state, () => state);
}
