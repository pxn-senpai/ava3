// Peer-to-peer screen sharing over WebRTC, with our own signalling server.
// One sharer sends the screen to up to MAX_VIEWERS viewers. Each viewer gets its own
// connection, so the sharer uploads one copy of the stream per viewer.

export const MAX_VIEWERS = 4;
export const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
// 720p at roughly 1.5 Mbps per viewer; the sharer's upload is the real limit.
export const BITRATE_PER_VIEWER = 1_500_000;

type SignalMsg =
	| { type: 'peers'; peers: { peerId: string; role: 'sharer' | 'viewer' }[] }
	| { type: 'peer-joined'; peerId: string; role: 'sharer' | 'viewer' }
	| { type: 'peer-left'; peerId: string }
	| { type: 'offer'; from: string; sdp: RTCSessionDescriptionInit }
	| { type: 'answer'; from: string; sdp: RTCSessionDescriptionInit }
	| { type: 'ice'; from: string; candidate: RTCIceCandidateInit }
	| { type: 'error'; message: string };

export interface ShareCallbacks {
	onStatus?: (text: string) => void;
	onError?: (message: string) => void;
	onViewerCount?: (count: number) => void;
	/** Viewer only: the remote screen stream arrived. */
	onStream?: (stream: MediaStream) => void;
	/** Viewer only: the sharer stopped. */
	onEnded?: () => void;
}

export interface ShareOptions {
	signalUrl: string;
	room: string;
	peerId: string;
	callbacks?: ShareCallbacks;
	/** Sharer only: where the screen comes from. Defaults to the system screen picker. */
	captureScreen?: () => Promise<MediaStream>;
}

abstract class Session {
	protected ws: WebSocket | null = null;
	protected peers = new Map<string, RTCPeerConnection>();
	// ICE candidates can arrive before the remote description; hold them until it is set.
	private pendingIce = new Map<string, RTCIceCandidateInit[]>();
	protected closed = false;

	constructor(protected opts: ShareOptions) {}

	protected open(role: 'sharer' | 'viewer'): Promise<void> {
		return new Promise((resolve, reject) => {
			const ws = new WebSocket(this.opts.signalUrl);
			this.ws = ws;
			ws.onopen = () => {
				ws.send(JSON.stringify({ type: 'join', room: this.opts.room, peerId: this.opts.peerId, role }));
				resolve();
			};
			ws.onerror = () => reject(new Error('could not reach the signalling server'));
			ws.onmessage = (event) => {
				let msg: SignalMsg;
				try {
					msg = JSON.parse(String(event.data)) as SignalMsg;
				} catch {
					return;
				}
				this.handleSignal(msg);
			};
			ws.onclose = () => this.onSocketClosed();
		});
	}

	protected send(msg: object) {
		if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
	}

	protected makePeer(remoteId: string): RTCPeerConnection {
		const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
		pc.onicecandidate = (e) => {
			if (e.candidate) this.send({ type: 'ice', to: remoteId, candidate: e.candidate.toJSON() });
		};
		this.peers.set(remoteId, pc);
		return pc;
	}

	protected dropPeer(remoteId: string) {
		this.peers.get(remoteId)?.close();
		this.peers.delete(remoteId);
		this.pendingIce.delete(remoteId);
	}

	protected async setRemote(remoteId: string, sdp: RTCSessionDescriptionInit) {
		const pc = this.peers.get(remoteId);
		if (!pc) return;
		await pc.setRemoteDescription(sdp);
		for (const c of this.pendingIce.get(remoteId) ?? []) {
			await pc.addIceCandidate(c).catch(() => {});
		}
		this.pendingIce.delete(remoteId);
	}

	protected addRemoteIce(remoteId: string, candidate: RTCIceCandidateInit) {
		const pc = this.peers.get(remoteId);
		if (pc?.remoteDescription) {
			void pc.addIceCandidate(candidate).catch(() => {});
			return;
		}
		// The peer (or its remote description) may not exist yet; queue until setRemote drains it.
		const queue = this.pendingIce.get(remoteId) ?? [];
		queue.push(candidate);
		this.pendingIce.set(remoteId, queue);
	}

	protected handleSignal(msg: SignalMsg) {
		if (msg.type === 'error') this.opts.callbacks?.onError?.(msg.message);
		this.onSignal(msg);
	}

	protected onSocketClosed() {
		if (!this.closed) this.opts.callbacks?.onStatus?.('signalling connection closed');
	}

	protected abstract onSignal(msg: SignalMsg): void;

	stop() {
		this.closed = true;
		for (const id of [...this.peers.keys()]) this.dropPeer(id);
		this.ws?.close();
		this.ws = null;
	}
}

export class ScreenSharer extends Session {
	private stream: MediaStream | null = null;

	/** The local screen stream, for showing a preview to the sharer. */
	get previewStream(): MediaStream | null {
		return this.stream;
	}

	async start(): Promise<void> {
		const capture = this.opts.captureScreen ?? (() => navigator.mediaDevices.getDisplayMedia({
			video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } },
			audio: false,
		}));
		this.stream = await capture();
		// If the user stops sharing from the system picker, end the session.
		this.stream.getVideoTracks()[0]?.addEventListener('ended', () => this.stop());
		await this.open('sharer');
		this.opts.callbacks?.onStatus?.('sharing');
	}

	protected onSignal(msg: SignalMsg) {
		switch (msg.type) {
			case 'peers':
				// Viewers that joined before the sharer started are already in the room.
				for (const p of msg.peers) {
					if (p.role === 'viewer') void this.offerTo(p.peerId);
				}
				break;
			case 'peer-joined':
				if (msg.role === 'viewer') void this.offerTo(msg.peerId);
				break;
			case 'peer-left':
				this.dropPeer(msg.peerId);
				this.reportViewers();
				break;
			case 'answer':
				void this.setRemote(msg.from, msg.sdp);
				break;
			case 'ice':
				this.addRemoteIce(msg.from, msg.candidate);
				break;
		}
	}

	private async offerTo(viewerId: string) {
		if (!this.stream || this.closed) return;
		if (this.peers.size >= MAX_VIEWERS) {
			this.opts.callbacks?.onError?.('the room already has 4 viewers');
			return;
		}
		const pc = this.makePeer(viewerId);
		for (const track of this.stream.getTracks()) pc.addTrack(track, this.stream);
		// Limit the upload per viewer so the stream does not flood a slow connection.
		for (const sender of pc.getSenders()) {
			if (sender.track?.kind !== 'video') continue;
			const params = sender.getParameters();
			params.encodings = [{ ...(params.encodings[0] ?? {}), maxBitrate: BITRATE_PER_VIEWER }];
			await sender.setParameters(params).catch(() => {});
		}
		const offer = await pc.createOffer();
		await pc.setLocalDescription(offer);
		this.send({ type: 'offer', to: viewerId, sdp: pc.localDescription });
		this.reportViewers();
	}

	private reportViewers() {
		this.opts.callbacks?.onViewerCount?.(this.peers.size);
	}

	stop() {
		this.stream?.getTracks().forEach((t) => t.stop());
		this.stream = null;
		super.stop();
		this.opts.callbacks?.onStatus?.('stopped');
	}
}

export class ScreenViewer extends Session {
	async start(): Promise<void> {
		await this.open('viewer');
		this.opts.callbacks?.onStatus?.('waiting for the sharer');
	}

	protected onSignal(msg: SignalMsg) {
		switch (msg.type) {
			case 'peers':
				if (!msg.peers.some((p) => p.role === 'sharer')) {
					this.opts.callbacks?.onStatus?.('nobody is sharing');
				}
				break;
			case 'peer-left':
				if (this.peers.has(msg.peerId)) {
					this.dropPeer(msg.peerId);
					this.opts.callbacks?.onEnded?.();
				}
				break;
			case 'offer':
				void this.answer(msg.from, msg.sdp);
				break;
			case 'ice':
				this.addRemoteIce(msg.from, msg.candidate);
				break;
		}
	}

	private async answer(sharerId: string, sdp: RTCSessionDescriptionInit) {
		const pc = this.makePeer(sharerId);
		pc.ontrack = (e) => {
			const [stream] = e.streams;
			this.opts.callbacks?.onStream?.(stream ?? new MediaStream([e.track]));
			this.opts.callbacks?.onStatus?.('watching');
		};
		await this.setRemote(sharerId, sdp);
		const answer = await pc.createAnswer();
		await pc.setLocalDescription(answer);
		this.send({ type: 'answer', to: sharerId, sdp: pc.localDescription });
	}
}
