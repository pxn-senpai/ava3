// Minimal signalling server for screen sharing.
// It only relays small setup messages (offer, answer, ICE candidates) between peers
// in the same room. Video and audio never pass through this server.
import { WebSocketServer } from 'ws';

export const MAX_VIEWERS = 4;
/** Setup messages are small. Anything bigger is refused before it is read into memory. */
export const MAX_MESSAGE_BYTES = 64 * 1024;
export const MAX_ROOMS = 1000;
export const MAX_ROOM_ID_CHARS = 200;
export const MAX_PEER_ID_CHARS = 64;
/** The only message types that are passed from one peer to another. */
const RELAYED = new Set(['offer', 'answer', 'ice']);

const isText = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;

// `token`: when set, every join must carry the same token, so only our own apps can use this server.
export function createSignalServer({ port = 8787, host = '127.0.0.1', token = process.env.SIGNAL_TOKEN ?? '' } = {}) {
  const rooms = new Map(); // roomId -> Map<peerId, { ws, role }>
  const wss = new WebSocketServer({ port, host, maxPayload: MAX_MESSAGE_BYTES });

  const send = (ws, msg) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };

  wss.on('connection', (ws) => {
    let roomId = null;
    let peerId = null;

    ws.on('error', () => {});

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return send(ws, { type: 'error', message: 'bad json' });
      }
      if (typeof msg !== 'object' || msg === null) return send(ws, { type: 'error', message: 'bad message' });

      if (msg.type === 'join') {
        if (roomId) return send(ws, { type: 'error', message: 'already joined' });
        if (token && msg.token !== token) return send(ws, { type: 'error', message: 'not allowed' });
        if (!isText(msg.room, MAX_ROOM_ID_CHARS) || !isText(msg.peerId, MAX_PEER_ID_CHARS)) {
          return send(ws, { type: 'error', message: 'bad room or peer id' });
        }
        const existing = rooms.get(msg.room);
        if (!existing && rooms.size >= MAX_ROOMS) return send(ws, { type: 'error', message: 'too many rooms' });
        const room = existing ?? new Map();
        if (room.has(msg.peerId)) return send(ws, { type: 'error', message: 'that peer id is already used' });
        const role = msg.role === 'sharer' ? 'sharer' : 'viewer';
        const sharerExists = [...room.values()].some((p) => p.role === 'sharer');
        const viewers = [...room.values()].filter((p) => p.role === 'viewer').length;

        if (role === 'sharer' && sharerExists) {
          return send(ws, { type: 'error', message: 'someone is already sharing' });
        }
        if (role === 'viewer' && viewers >= MAX_VIEWERS) {
          return send(ws, { type: 'error', message: 'the room is full' });
        }
        roomId = msg.room;
        peerId = msg.peerId;
        room.set(peerId, { ws, role });
        rooms.set(roomId, room);

        // Tell the new peer who is already here, and tell the others about the newcomer.
        const others = [...room.entries()]
          .filter(([id]) => id !== peerId)
          .map(([id, p]) => ({ peerId: id, role: p.role }));
        send(ws, { type: 'peers', peers: others });
        for (const [id, p] of room) {
          if (id !== peerId) send(p.ws, { type: 'peer-joined', peerId, role });
        }
        return;
      }

      // Everything else is relayed to one peer in the same room.
      if (!roomId) return send(ws, { type: 'error', message: 'join first' });
      // Only setup messages are passed on, so a peer cannot pretend to be the server.
      if (!RELAYED.has(msg.type)) return send(ws, { type: 'error', message: 'unknown message type' });
      const room = rooms.get(roomId);
      const target = typeof msg.to === 'string' ? room?.get(msg.to) : undefined;
      if (!target) return send(ws, { type: 'error', message: 'peer not found' });
      send(target.ws, { ...msg, from: peerId });
    });

    ws.on('close', () => {
      if (!roomId) return;
      const room = rooms.get(roomId);
      // Only remove our own entry: the id could in theory belong to a newer connection.
      if (room?.get(peerId)?.ws === ws) room.delete(peerId);
      if (room) {
        for (const p of room.values()) send(p.ws, { type: 'peer-left', peerId });
        if (room.size === 0) rooms.delete(roomId);
      }
    });
  });

  return wss;
}

// Run directly: `node server.mjs`
// HOST defaults to 0.0.0.0 so people on other computers can reach the relay.
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? '0.0.0.0';
  createSignalServer({ port, host });
  console.log(`signalling server on ws://${host}:${port}`);
}
