import { useEffect, useState } from 'react';
import { emit, listen } from '@tauri-apps/api/event';
import { IS_DESKTOP } from '../bridge';
import { OVERLAY_EVENT, OVERLAY_READY } from '../lib/overlay';
import type { OverlayState } from '../lib/overlay';
import { useSettings } from '../settings';

/** Most names the overlay lists; the rest are counted. The window does not resize, so the list must fit. */
const MAX_NAMES = 14;

/** The overlay window's content: the channel and who is in it. Shows nothing until the list arrives. */
export function OverlayView() {
  const { t } = useSettings();
  const [state, setState] = useState<OverlayState | null>(null);

  useEffect(() => {
    if (IS_DESKTOP) {
      let stopped = false;
      let off: (() => void) | undefined;
      listen<OverlayState>(OVERLAY_EVENT, (e) => setState(e.payload)).then((u) => {
        if (stopped) {
          u();
          return;
        }
        off = u;
        // Ask the main window for the list now that we are listening.
        void emit(OVERLAY_READY);
      });
      return () => {
        stopped = true;
        off?.();
      };
    }
    // Browser preview: the same list arrives as a window event.
    const onState = (e: Event) => setState((e as CustomEvent<OverlayState>).detail);
    window.addEventListener(OVERLAY_EVENT, onState);
    return () => window.removeEventListener(OVERLAY_EVENT, onState);
  }, []);

  if (!state) return null;

  return (
    <div className="ov-card" role="status" aria-live="polite">
      <div className="ov-head">
        <span className="ov-channel">{state.channel || state.server || t('overlayTitle')}</span>
        {state.channel && <span className="ov-count">{state.people.length}</span>}
      </div>
      {!state.channel ? (
        <p className="ov-empty">{t('overlayOffline')}</p>
      ) : state.people.length === 0 ? (
        <p className="ov-empty">{t('overlayEmpty')}</p>
      ) : (
        <ul className="ov-list">
          {state.people.slice(0, MAX_NAMES).map((p) => (
            <li key={p.id} className={`ov-row${p.talking ? ' talking' : ''}${p.self ? ' self' : ''}`}>
              <span className="ov-dot" aria-hidden="true" />
              <span className="ov-name">{p.name}</span>
              {p.muted && <span className="ov-muted" aria-label={t('overlayMuted')}>🔇</span>}
            </li>
          ))}
          {state.people.length > MAX_NAMES && (
            <li className="ov-more">+{state.people.length - MAX_NAMES}</li>
          )}
        </ul>
      )}
    </div>
  );
}
