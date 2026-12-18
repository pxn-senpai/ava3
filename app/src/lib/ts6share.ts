import { useCallback, useEffect, useRef, useState } from 'react';
import type { ServerState, StreamCommandEvent } from '../types';

/** Capture presets. "source" keeps whatever the screen really is, without a resolution cap. */
export type ShareQuality = 'source' | '1080' | '720' | '480';

export type GoLiveOptions = {
  quality: ShareQuality;
  fps: 30 | 60;
  audio: boolean;
};

export type Ts6Share = { id: string; clientId: number; name: string };

/** Bitrate sent to the server for the stream; the server uses it to size the encode. */
const BITRATE: Record<ShareQuality, number> = {
  source: 8_000_000,
  '1080': 6_000_000,
  '720': 3_000_000,
  '480': 1_200_000,
};

const HEIGHT: Record<ShareQuality, number | undefined> = {
  source: undefined,
  '1080': 1080,
  '720': 720,
  '480': 480,
};

const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

type PeerState = {
  pc: RTCPeerConnection;
  streamId: string;
  clientId: number;
  kind: 'publisher' | 'viewer';
  remoteReady: boolean;
  pendingCandidates: RTCIceCandidateInit[];
};

function fields(event: StreamCommandEvent): Record<string, string> {
  return Object.fromEntries(event.arguments);
}

function encodeSignal(cmd: string, args: unknown): string {
  return JSON.stringify({ cmd, args });
}

function iceArgs(candidate: RTCIceCandidate): string {
  return encodeSignal('iceCandidate', {
    sdp: candidate.candidate,
    mid: candidate.sdpMid,
    mLine: candidate.sdpMLineIndex,
  });
}

const peerKey = (streamId: string, clientId: number) => `${streamId}:${clientId}`;

type SendStream = (command: string, args: [string, string][]) => void;

/**
 * TS6 in-channel screen sharing: the server carries the signalling, the picture goes peer to peer.
 * One hook per connection; the header button and the stage both read from it.
 */
export function useTs6Share(options: {
  server: ServerState | null;
  selfId: number;
  enabled: boolean;
  onRequest: SendStream;
}) {
  const { server, selfId, enabled, onRequest } = options;
  const commands = server?.streamCommands ?? [];
  const [capture, setCapture] = useState<MediaStream | null>(null);
  const [ownStream, setOwnStream] = useState<string | null>(null);
  const [shares, setShares] = useState<Ts6Share[]>([]);
  const [pending, setPending] = useState<Ts6Share[]>([]);
  const [viewing, setViewing] = useState<Record<string, MediaStream>>({});
  const [viewers, setViewers] = useState(0);
  const [error, setError] = useState('');
  const [goLive, setGoLive] = useState(false);
  const [starting, setStarting] = useState(false);

  const send = useRef(onRequest);
  useEffect(() => {
    send.current = onRequest;
  }, [onRequest]);

  const seen = useRef(new Set(commands.map((event) => event.receivedAt)));
  const ownStreamRef = useRef<string | null>(null);
  const captureRef = useRef<MediaStream | null>(null);
  const peers = useRef(new Map<string, PeerState>());
  const requests = useRef(new Map<string, Ts6Share>());
  const askedInfo = useRef(false);

  const closePeer = useCallback((streamId: string, clientId?: number) => {
    let closedViewer = false;
    for (const [key, entry] of peers.current) {
      if (entry.streamId !== streamId || (clientId !== undefined && entry.clientId !== clientId)) continue;
      entry.pc.close();
      peers.current.delete(key);
      if (entry.kind === 'viewer') closedViewer = true;
    }
    if (closedViewer) {
      setViewing((current) => {
        if (!(streamId in current)) return current;
        const next = { ...current };
        delete next[streamId];
        return next;
      });
    }
  }, []);

  /** Ask the server who is streaming when this connection becomes usable. */
  useEffect(() => {
    if (!enabled) {
      askedInfo.current = false;
      return;
    }
    if (askedInfo.current || !server?.snapshot) return;
    askedInfo.current = true;
    for (const client of server.snapshot.clients) {
      send.current('requeststreaminfo', [['clid', String(client.id)]]);
    }
  }, [enabled, server?.snapshot]);

  /** Nothing of ours may keep capturing when the connection goes away. */
  useEffect(() => {
    if (enabled) return;
    for (const { pc } of peers.current.values()) pc.close();
    peers.current.clear();
    captureRef.current?.getTracks().forEach((track) => track.stop());
    captureRef.current = null;
    ownStreamRef.current = null;
    requests.current.clear();
    setCapture(null);
    setOwnStream(null);
    setShares([]);
    setPending([]);
    setViewing({});
    setViewers(0);
    setGoLive(false);
    setStarting(false);
  }, [enabled]);

  const stop = useCallback(() => {
    const id = ownStreamRef.current;
    if (id) send.current('stopstream', [['id', id], ['reason', '0']]);
    ownStreamRef.current = null;
    setOwnStream(null);
    captureRef.current?.getTracks().forEach((track) => track.stop());
    captureRef.current = null;
    setCapture(null);
    for (const peer of [...peers.current.values()]) {
      if (peer.kind === 'publisher') closePeer(peer.streamId, peer.clientId);
    }
    setViewers(0);
    setPending([]);
  }, [closePeer]);

  /** Screen capture + `setupstream`. Resolves once the local preview is running. */
  const start = useCallback(
    async (opts: GoLiveOptions) => {
      setError('');
      setStarting(true);
      try {
        const height = HEIGHT[opts.quality];
        const media = await navigator.mediaDevices.getDisplayMedia({
          video: height
            ? { height: { ideal: height }, frameRate: { ideal: opts.fps, max: opts.fps } }
            : { frameRate: { ideal: opts.fps, max: opts.fps } },
          audio: opts.audio,
        });
        const hasAudio = media.getAudioTracks().length > 0;
        captureRef.current = media;
        setCapture(media);
        media.getVideoTracks()[0]?.addEventListener('ended', stop, { once: true });
        const bitrate = Math.round(BITRATE[opts.quality] * (opts.fps === 60 ? 1.5 : 1));
        send.current('setupstream', [
          ['name', `${server?.config.nickname ?? 'ava'}'s screen`],
          // 3 = screen in TeamSpeak 6's StreamType (2 is a camera).
          ['type', '3'],
          ['bitrate', String(bitrate)],
          ['accessibility', '1'],
          ['mode', '1'],
          // 0 means "no viewer limit"; the server and our upload are the only real limits.
          ['viewer_limit', '0'],
          ['audio', hasAudio ? '1' : '0'],
        ]);
        setGoLive(false);
      } catch (e) {
        setCapture(null);
        setError(e instanceof Error && e.name === 'NotAllowedError' ? 'cancelled' : String(e));
      } finally {
        setStarting(false);
      }
    },
    [server?.config.nickname, stop],
  );

  const watch = useCallback((share: Ts6Share) => {
    requests.current.set(`watch:${share.id}`, share);
    send.current('joinstreamrequest', [
      ['id', share.id],
      ['clid', String(share.clientId)],
      ['msg', ''],
      ['is_remove', '0'],
    ]);
  }, []);

  const unwatch = useCallback(
    (share: Ts6Share) => {
      closePeer(share.id, share.clientId);
      send.current('joinstreamrequest', [
        ['id', share.id],
        ['clid', String(share.clientId)],
        ['msg', ''],
        ['is_remove', '1'],
      ]);
    },
    [closePeer],
  );

  const answerJoin = useCallback(
    async (request: Ts6Share, accept: boolean) => {
      setPending((current) => current.filter((r) => r.id !== request.id || r.clientId !== request.clientId));
      if (!accept || !captureRef.current) {
        send.current('respondjoinstreamrequest', [
          ['id', request.id],
          ['clid', String(request.clientId)],
          ['msg', ''],
          ['offer', ''],
          ['decision', '0'],
        ]);
        return;
      }
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      closePeer(request.id, request.clientId);
      const peerState: PeerState = {
        pc,
        streamId: request.id,
        clientId: request.clientId,
        kind: 'publisher',
        remoteReady: false,
        pendingCandidates: [],
      };
      peers.current.set(peerKey(request.id, request.clientId), peerState);
      const media = captureRef.current;
      const tracks = media.getTracks();
      if (!tracks.some((track) => track.kind === 'audio')) pc.addTransceiver('audio', { direction: 'sendonly' });
      for (const track of tracks) pc.addTrack(track, media);
      const early: RTCIceCandidate[] = [];
      let accepted = false;
      const sendCandidate = (candidate: RTCIceCandidate) =>
        send.current('streamsignaling', [
          ['id', request.id],
          ['clid', String(request.clientId)],
          ['json', iceArgs(candidate)],
        ]);
      pc.onicecandidate = (e) => {
        if (!e.candidate) return;
        if (accepted) sendCandidate(e.candidate);
        else early.push(e.candidate);
      };
      try {
        await pc.setLocalDescription(await pc.createOffer());
        send.current('respondjoinstreamrequest', [
          ['id', request.id],
          ['clid', String(request.clientId)],
          ['msg', ''],
          ['offer', pc.localDescription?.sdp ?? ''],
          ['decision', '1'],
        ]);
        accepted = true;
        early.splice(0).forEach(sendCandidate);
        setViewers((n) => n + 1);
      } catch (e) {
        closePeer(request.id, request.clientId);
        setError(String(e));
      }
    },
    [closePeer],
  );

  /** Everything the server tells us about streams arrives here. */
  useEffect(() => {
    const fresh = commands.filter((event) => !seen.current.has(event.receivedAt));
    for (const event of fresh) seen.current.add(event.receivedAt);
    if (seen.current.size > 400) seen.current = new Set(commands.map((event) => event.receivedAt));
    for (const event of fresh) {
      const p = fields(event);
      const id = p.id ?? '';
      const clientId = Number(p.clid ?? 0);
      if (event.command === 'notifystreamstarted' || event.command === 'notifystreaminfo') {
        if (!id) continue;
        if (clientId === selfId) {
          ownStreamRef.current = id;
          setOwnStream(id);
        } else {
          const share = { id, clientId, name: p.name || 'Screen share' };
          setShares((current) => (current.some((s) => s.id === id) ? current : [...current, share]));
        }
      } else if (event.command === 'notifystreamupdated' && id) {
        // Only the fields that changed are in the event; a missing name keeps the old one.
        if (p.name) setShares((current) => current.map((s) => (s.id === id ? { ...s, name: p.name! } : s)));
      } else if (event.command === 'notifyjoinstreamrequest' && id) {
        if (p.is_remove === '1') {
          closePeer(id, clientId);
          requests.current.delete(`${id}:${clientId}`);
          setPending((current) => current.filter((r) => r.id !== id || r.clientId !== clientId));
          if (id === ownStreamRef.current) setViewers((n) => Math.max(0, n - 1));
          continue;
        }
        if (id !== ownStreamRef.current) continue;
        const watcher = server?.snapshot?.clients.find((c) => c.id === clientId)?.nickname;
        const request = { id, clientId, name: watcher || p.msg || 'Someone' };
        requests.current.set(`${id}:${clientId}`, request);
        setPending((current) => [...current.filter((r) => r.id !== id || r.clientId !== clientId), request]);
      } else if (event.command === 'notifyrespondjoinstreamrequest' && id) {
        const request = requests.current.get(`watch:${id}`);
        if (p.decision !== '1') {
          requests.current.delete(`watch:${id}`);
          if (request) setError('denied');
          continue;
        }
        if (!p.offer) {
          requests.current.delete(`watch:${id}`);
          setError('invalid');
          continue;
        }
        const streamerId = request?.clientId ?? clientId;
        const key = peerKey(id, streamerId);
        closePeer(id, streamerId);
        const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
        const peerState: PeerState = {
          pc,
          streamId: id,
          clientId: streamerId,
          kind: 'viewer',
          remoteReady: false,
          pendingCandidates: [],
        };
        peers.current.set(key, peerState);
        pc.ontrack = (e) => setViewing((current) => ({ ...current, [id]: e.streams[0] }));
        pc.onicecandidate = (e) => {
          if (e.candidate) {
            send.current('streamsignaling', [
              ['id', id],
              ['clid', String(streamerId)],
              ['json', iceArgs(e.candidate)],
            ]);
          }
        };
        void pc
          .setRemoteDescription({ type: 'offer', sdp: p.offer })
          .then(() => {
            peerState.remoteReady = true;
            return Promise.all(peerState.pendingCandidates.splice(0).map((c) => pc.addIceCandidate(c)));
          })
          .then(() => pc.createAnswer())
          .then((answer) => pc.setLocalDescription(answer))
          .then(() =>
            send.current('streamsignaling', [
              ['id', id],
              ['clid', String(streamerId)],
              ['json', encodeSignal('answer', { answer: pc.localDescription?.sdp ?? '' })],
            ]),
          )
          .catch((e: unknown) => setError(String(e)));
        requests.current.delete(`watch:${id}`);
      } else if (event.command === 'notifystreamsignaling' && id) {
        const peer = peers.current.get(peerKey(id, clientId));
        if (!peer || peer.clientId !== clientId) continue;
        try {
          const signal = JSON.parse(p.json ?? '') as { cmd?: string; args?: Record<string, unknown> };
          if (signal.cmd === 'answer' && typeof signal.args?.answer === 'string') {
            void peer.pc
              .setRemoteDescription({ type: 'answer', sdp: signal.args.answer })
              .then(() => {
                peer.remoteReady = true;
                return Promise.all(peer.pendingCandidates.splice(0).map((c) => peer.pc.addIceCandidate(c)));
              })
              .catch((e: unknown) => setError(String(e)));
          } else if (signal.cmd === 'iceCandidate' && typeof signal.args?.sdp === 'string') {
            const candidate = {
              candidate: signal.args.sdp,
              sdpMid: typeof signal.args.mid === 'string' ? signal.args.mid : null,
              sdpMLineIndex: typeof signal.args.mLine === 'number' ? signal.args.mLine : null,
            };
            if (peer.remoteReady) void peer.pc.addIceCandidate(candidate);
            else peer.pendingCandidates.push(candidate);
          }
        } catch (e) {
          setError(String(e));
        }
      } else if (event.command === 'notifystreamstopped' && id) {
        closePeer(id);
        setShares((current) => current.filter((s) => s.id !== id));
        setPending((current) => current.filter((s) => s.id !== id));
        if (ownStreamRef.current === id) {
          ownStreamRef.current = null;
          setOwnStream(null);
          captureRef.current?.getTracks().forEach((track) => track.stop());
          captureRef.current = null;
          setCapture(null);
          setViewers(0);
        }
      }
    }
  }, [commands, closePeer, selfId, server?.snapshot]);

  /** Leaving the app must not leave a stream running on the server. */
  useEffect(
    () => () => {
      const id = ownStreamRef.current;
      if (id) send.current('stopstream', [['id', id], ['reason', '0']]);
      ownStreamRef.current = null;
      for (const { pc } of peers.current.values()) pc.close();
      captureRef.current?.getTracks().forEach((track) => track.stop());
    },
    [],
  );

  return {
    enabled,
    live: ownStream !== null,
    starting,
    capture,
    shares,
    pending,
    viewing,
    viewers,
    error,
    goLive,
    setGoLive,
    start,
    stop,
    watch,
    unwatch,
    answerJoin,
    dismissError: () => setError(''),
  };
}

export type Ts6ShareController = ReturnType<typeof useTs6Share>;
