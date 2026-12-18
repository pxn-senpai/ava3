// Checks the relay with two clients: a sharer and a viewer in one room.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createSignalServer, MAX_VIEWERS } from '../server.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function client(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const messages = [];
  ws.on('message', (raw) => messages.push(JSON.parse(String(raw))));
  const opened = new Promise((res, rej) => {
    ws.on('open', res);
    ws.on('error', rej);
  });
  return {
    ws,
    messages,
    open: () => opened,
    join: (room, peerId, role) => ws.send(JSON.stringify({ type: 'join', room, peerId, role })),
  };
}

test('sharer and viewer see each other and setup messages are relayed', async () => {
  const port = 8899;
  const server = createSignalServer({ port, host: '127.0.0.1' });
  const all = [];
  const join = async (id, role) => {
    const c = client(port);
    all.push(c);
    await c.open();
    c.join('room-1', id, role);
    await wait(150);
    return c;
  };
  try {
    const sharer = await join('s1', 'sharer');
    const viewer = await join('v1', 'viewer');

    assert.deepEqual(viewer.messages[0], { type: 'peers', peers: [{ peerId: 's1', role: 'sharer' }] });
    assert.deepEqual(
      sharer.messages.find((m) => m.type === 'peer-joined'),
      { type: 'peer-joined', peerId: 'v1', role: 'viewer' },
    );

    viewer.messages.length = 0;
    sharer.ws.send(JSON.stringify({ type: 'offer', to: 'v1', sdp: { type: 'offer', sdp: 'x' } }));
    await wait(200);
    assert.equal(viewer.messages[0].from, 's1');
    assert.equal(viewer.messages[0].sdp.sdp, 'x');

    // A room that already has a sharer refuses a second one.
    const other = await join('s2', 'sharer');
    assert.match(other.messages[0].message, /already sharing/);

    // The room takes MAX_VIEWERS; the next viewer is refused.
    for (let i = 2; i <= MAX_VIEWERS + 1; i++) await join(`v${i}`, 'viewer');
    const extra = await join('v9', 'viewer');
    assert.match(extra.messages[0].message, /full/);
  } finally {
    for (const c of all) c.ws.close();
    await wait(100);
    server.close();
  }
});
