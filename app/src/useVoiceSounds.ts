import { useEffect, useRef } from 'react';
import type { ServerState } from './types';
import { playJoin, playLeave, playSelfJoin, playSelfLeave } from './sounds';

interface Previous {
  channel: number | null;
  /** Other users and the channel they were in. */
  others: Map<number, number>;
  /** Nicknames of the other users, so a leave can name the person who left. */
  names: Map<number, string>;
}

/**
 * Plays a join or leave sound when we enter or leave a channel, and when someone else
 * enters or leaves the channel we are in. The first snapshot of a connection is silent.
 */
export interface PresenceOptions {
  /** Someone entered the channel we are in. */
  onJoin?: (name: string) => void;
  /** Someone left the channel we are in. */
  onLeave?: (name: string) => void;
}

export function useVoiceSounds(servers: Record<string, ServerState>, options: PresenceOptions = {}) {
  const previous = useRef(new Map<string, Previous>());
  // Read through a ref, so a new options object does not restart the effect.
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    for (const server of Object.values(servers)) {
      const id = server.config.id;
      // The connection ended: if we were in a channel, that is when the leave sound plays (once).
      if (server.status !== 'connected') {
        const before = previous.current.get(id);
        previous.current.delete(id);
        if (before && server.status === 'disconnected') playSelfLeave();
        continue;
      }
      const snap = server.snapshot;
      if (!snap) {
        previous.current.delete(id);
        continue;
      }
      const me = snap.clients.find((c) => c.isSelf);
      // A snapshot without our own client is not a move: keep the last known state, so no sound plays.
      if (!me) continue;
      const channel = me.channelId;
      const others = new Map<number, number>();
      const names = new Map<number, string>();
      for (const c of snap.clients) {
        if (c.isSelf) continue;
        others.set(c.id, c.channelId);
        names.set(c.id, c.nickname);
      }

      const prev = previous.current.get(id);
      previous.current.set(id, { channel, others, names });
      if (!prev) continue;

      if (channel !== prev.channel) {
        // We moved to another channel: a join sound on arrival. Leaving the server entirely is
        // handled above, so there is nothing else to play here.
        playSelfJoin();
        continue;
      }
      if (channel === null) continue;

      // Someone entered or left our channel while we stayed in it.
      let joined = false;
      let left = false;
      for (const [userId, ch] of others) {
        if (ch !== channel || prev.others.get(userId) === channel) continue;
        joined = true;
        optionsRef.current.onJoin?.(names.get(userId) ?? '');
      }
      for (const [userId, ch] of prev.others) {
        if (ch !== channel || others.get(userId) === channel) continue;
        left = true;
        optionsRef.current.onLeave?.(prev.names.get(userId) ?? '');
      }
      if (joined) playJoin();
      else if (left) playLeave();
    }
  }, [servers]);
}
