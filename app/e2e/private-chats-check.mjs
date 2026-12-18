// Checks that a private conversation stays with the right person across connections.
// Run: node --experimental-strip-types app/e2e/private-chats-check.mjs
import { persistable, reconcilePrivate } from '../src/lib/privateChats.ts';

let failed = 0;
const check = (name, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed++;
};

const client = (id, key, extra = {}) => ({ id, avatarKey: key, channelId: 1, nickname: key, groupIds: [], ...extra });
const snap = (selfId, clients) => ({ selfId, clients: [client(selfId, 'me', { isSelf: true }), ...clients], channels: [], groups: [] });
const msg = (id, from, text, ts, fromSelf) => ({ id, from: { id: from, nickname: 'x' }, text, ts, ...(fromSelf ? { fromSelf: true } : {}) });

// Session 1: Anna is client 5. We talk.
let s = { config: {}, status: 'connected', messages: {}, snapshot: snap(2, [client(5, 'anna')]) };
Object.assign(s, reconcilePrivate(s, s.snapshot));
s.privateMessages = { 5: [msg('a', 5, 'hi from anna', 1), msg('b', 2, 'hi anna', 2, true)] };
const saved = persistable(s);
check('saved under the stable key', Object.keys(saved).join() === 'anna' && saved.anna.length === 2);

// Session 2: a new connection. Bob now has client id 5, Anna is 9, and our own id is 7.
let t = { config: {}, status: 'connecting', messages: {}, privateMessages: {}, privateArchive: saved, pmKeys: {} };
const snap2 = snap(7, [client(5, 'bob'), client(9, 'anna')]);
Object.assign(t, reconcilePrivate(t, snap2));
check('Bob (id 5) does not get Anna\'s messages', !t.privateMessages[5]);
check('Anna (id 9) gets her conversation', t.privateMessages[9]?.length === 2);
check('her messages point at her new id', t.privateMessages[9][0].from.id === 9);
check('our own message points at our new id', t.privateMessages[9][1].from.id === 7);
check('the archive no longer holds her conversation', !t.privateArchive.anna);

// In one connection: id 9 leaves and a different person takes id 9.
t.snapshot = snap2;
t.privateMessages[9] = [...t.privateMessages[9], msg('c', 9, 'more', 3)];
const snap3 = snap(7, [client(5, 'bob'), client(9, 'carl')]);
Object.assign(t, reconcilePrivate(t, snap3));
check('Carl (same id) does not get Anna\'s messages', !t.privateMessages[9]);
check('Anna\'s conversation is filed under her key', t.privateArchive.anna?.length === 3);

// Anna comes back with another id (12): the conversation follows her.
const snap4 = snap(7, [client(12, 'anna'), client(9, 'carl')]);
Object.assign(t, reconcilePrivate(t, snap4));
check('Anna with a new id gets it back', t.privateMessages[12]?.length === 3);

// A person without a stable key is not saved at all.
const u = { config: {}, status: 'connected', messages: {}, snapshot: snap(2, [client(6, undefined)]), privateMessages: { 6: [msg('z', 6, 'x', 1)] } };
check('no key, no saving', Object.keys(persistable(u)).length === 0);

if (failed) process.exit(1);
console.log('ALL PASSED');
