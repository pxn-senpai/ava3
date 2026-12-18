// Test harness only: exposes the screen-share module to Playwright.
import { ScreenSharer, ScreenViewer } from '../../src/lib/screenshare';

const params = new URLSearchParams(location.search);
const signalUrl = params.get('signal') ?? 'ws://127.0.0.1:8787';
const room = params.get('room') ?? 'test-room';
const role = params.get('role') ?? 'viewer';
const peerId = params.get('peer') ?? crypto.randomUUID();

const log: string[] = [];
const callbacks = {
	onStatus: (t: string) => log.push(`status:${t}`),
	onError: (m: string) => log.push(`error:${m}`),
	onViewerCount: (n: number) => log.push(`viewers:${n}`),
	onStream: (s: MediaStream) => {
		const video = document.createElement('video');
		video.autoplay = true;
		video.muted = true;
		video.srcObject = s;
		document.body.appendChild(video);
		log.push('stream:received');
	},
	onEnded: () => log.push('ended'),
};

// A moving picture stands in for the screen, so the test does not need a screen picker.
function fakeScreen(): Promise<MediaStream> {
	const canvas = document.createElement('canvas');
	canvas.width = 1280;
	canvas.height = 720;
	const ctx = canvas.getContext('2d')!;
	let t = 0;
	setInterval(() => {
		ctx.fillStyle = `hsl(${t % 360}, 60%, 40%)`;
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		t += 3;
	}, 33);
	return Promise.resolve(canvas.captureStream(30));
}

(window as any).__log = log;
(window as any).__start = async () => {
	if (role === 'sharer') {
		const s = new ScreenSharer({ signalUrl, room, peerId, callbacks, captureScreen: fakeScreen });
		(window as any).__session = s;
		await s.start();
	} else {
		const v = new ScreenViewer({ signalUrl, room, peerId, callbacks });
		(window as any).__session = v;
		await v.start();
	}
	return peerId;
};
