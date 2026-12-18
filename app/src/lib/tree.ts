import type { Channel } from '../types';
import { spacerLabel } from './util';

export type Row =
  | { kind: 'category'; key: string; label: string }
  | { kind: 'channel'; key: string; channel: Channel; depth: number; category: string | null };

/**
 * Turns the flat TeamSpeak channel list into the rows a Discord-like sidebar shows.
 * - A spacer channel ("[cspacer]Title") becomes a category header, unless people are in it.
 * - Every other channel is a room. Sub-channels are indented under their parent.
 */
export function buildRows(channels: Channel[], occupied?: Set<number>): Row[] {
  const byParent = new Map<number, Channel[]>();
  for (const c of channels) {
    const list = byParent.get(c.parentId) ?? [];
    list.push(c);
    byParent.set(c.parentId, list);
  }
  for (const list of byParent.values()) list.sort((a, b) => a.order - b.order);

  const rows: Row[] = [];
  let category: string | null = null;

  const walk = (list: Channel[], depth: number) => {
    for (const ch of list) {
      if (ch.isSpacer && depth === 0) {
        if (!occupied?.has(ch.id)) {
          category = `cat-${ch.id}`;
          rows.push({ kind: 'category', key: category, label: spacerLabel(ch.name) });
          continue;
        }
        // A spacer with people in it is shown as a room, so those people can be seen and joined.
        // It must not belong to the category above it, or hiding that category would hide the room too.
        category = null;
      }
      rows.push({ kind: 'channel', key: `ch-${ch.id}`, channel: ch, depth, category });
      walk(byParent.get(ch.id) ?? [], depth + 1);
    }
  };
  walk(byParent.get(0) ?? [], 0);
  return rows;
}
