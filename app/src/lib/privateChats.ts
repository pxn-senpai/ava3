// Private conversations follow the other person's stable key, not the client id (which changes on every connection).
import type { ChatMessage, ServerState, Snapshot } from '../types';

/** Joins two lists of messages: no duplicates, oldest first, the newest 200. */
export function mergeMessages(a: ChatMessage[] | undefined, b: ChatMessage[] | undefined): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const m of [...(a ?? []), ...(b ?? [])]) byId.set(m.id, m);
  return [...byId.values()].sort((x, y) => x.ts - y.ts).slice(-200);
}

/** Gives restored messages the client ids of this connection, so "mine" and the avatars are right. */
export function restamp(list: ChatMessage[], peerId: number, selfId: number): ChatMessage[] {
  return list.map((m) => ({ ...m, from: { ...m.from, id: m.fromSelf ? selfId : peerId } }));
}

/**
 * Everything worth keeping on disk, by the other person's stable key. A conversation whose
 * person has no stable key is not saved, because it could be attached to someone else later.
 */
export function persistable(s: ServerState): Record<string, ChatMessage[]> {
  const out: Record<string, ChatMessage[]> = { ...(s.privateArchive ?? {}) };
  for (const [peer, list] of Object.entries(s.privateMessages ?? {})) {
    const id = Number(peer);
    const key = s.pmKeys?.[id] ?? s.snapshot?.clients.find((c) => c.id === id)?.avatarKey;
    if (key && list.length > 0) out[key] = mergeMessages(out[key], list);
  }
  return out;
}

/** Keeps private conversations with the right person when the client list changes. */
export function reconcilePrivate(
  s: ServerState,
  snapshot: Snapshot,
): Pick<ServerState, 'privateMessages' | 'privateArchive' | 'pmKeys'> {
  const pm = { ...(s.privateMessages ?? {}) };
  const archive = { ...(s.privateArchive ?? {}) };
  const keys = { ...(s.pmKeys ?? {}) };
  const present = new Set(snapshot.clients.map((c) => c.id));
  for (const c of snapshot.clients) {
    const key = c.avatarKey;
    if (!key || c.isSelf) continue;
    const before = keys[c.id];
    if (before && before !== key) {
      // This client id now belongs to someone else: the old conversation goes back to its owner.
      if (pm[c.id]?.length) archive[before] = mergeMessages(archive[before], pm[c.id]);
      delete pm[c.id];
    }
    keys[c.id] = key;
    // The same person came back with a new client id: move the conversation over.
    for (const [oldText, oldKey] of Object.entries(keys)) {
      const old = Number(oldText);
      if (oldKey === key && old !== c.id && !present.has(old)) {
        if (pm[old]?.length) pm[c.id] = mergeMessages(pm[c.id], restamp(pm[old], c.id, snapshot.selfId));
        delete pm[old];
        delete keys[old];
      }
    }
    const stored = archive[key];
    if (stored?.length) {
      pm[c.id] = mergeMessages(pm[c.id], restamp(stored, c.id, snapshot.selfId));
      delete archive[key];
    }
  }
  return { privateMessages: pm, privateArchive: archive, pmKeys: keys };
}
