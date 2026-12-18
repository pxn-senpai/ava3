import { useState } from 'react';
import { CHANGELOG } from './changelog';

const KEY = 'hamseda.whatsNewSeen';

/** Compares two version strings like "0.2.36": negative when a is older, positive when newer. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Every release that has notes, newest first. */
export function releaseVersions(): string[] {
  return Object.keys(CHANGELOG).sort((x, y) => compareVersions(y, x));
}

/** The newest version the user has seen. Falls back to the older banner key, so existing users keep their state. */
function readSeen(): string | null {
  try {
    return localStorage.getItem(KEY) ?? localStorage.getItem('hamseda.seenVersion');
  } catch {
    return null;
  }
}

/**
 * Tracks which release notes the user has seen. A brand-new install has seen nothing it can
 * count, so it shows no badge until a newer release appears.
 */
export function useWhatsNew() {
  const [seen, setSeen] = useState<string | null>(() => readSeen());
  const unread =
    seen === null ? 0 : releaseVersions().filter((v) => compareVersions(v, seen) > 0).length;

  const markSeen = () => {
    const newest = releaseVersions()[0];
    if (!newest) return;
    try {
      localStorage.setItem(KEY, newest);
    } catch {
      /* storage blocked: the badge may come back next time */
    }
    setSeen(newest);
  };

  return { seen, unread, markSeen };
}
