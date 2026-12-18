import { useEffect, useState } from 'react';
import { useSettings } from '../settings';
import { DEFAULT_BINDINGS, bindingFromEvent, bindingLabel, matchesBinding, validateBinding } from '../lib/keys';
import type { Binding, BindingError } from '../lib/keys';

// Quick picks. Mouse buttons are not offered: keyboard events cannot see them.
const PRESETS: Binding[] = [
  { code: 'KeyV', ctrl: false, shift: false, alt: false },
  { code: 'Space', ctrl: false, shift: false, alt: false },
  { code: 'KeyX', ctrl: false, shift: false, alt: false },
  { code: 'F13', ctrl: false, shift: false, alt: false },
];

// Recording stops by itself after this long, so the screen never gets stuck.
const WAIT_MS = 10_000;

/** Talk-key picker for push-to-talk mode: shows the key, changes it, and tests it in place. */
export function PttKeyPicker() {
  const { t, bindings, setBindings } = useSettings();
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<BindingError | null>(null);
  const [held, setHeld] = useState(false);
  const current = bindings.ptt;

  // Listen for the new key while recording. Esc cancels.
  useEffect(() => {
    if (!recording) return;
    const timer = window.setTimeout(() => {
      setRecording(false);
      setError(null);
    }, WAIT_MS);
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      // Stop here so the key does not also trigger the app or close the dialog.
      e.stopPropagation();
      if (e.code === 'Escape') {
        setRecording(false);
        setError(null);
        return;
      }
      const next = bindingFromEvent(e);
      // Only a modifier was pressed so far: wait for the real key.
      if (!next) return;
      const err = validateBinding('ptt', next, { ...bindings, ptt: next });
      if (err) {
        setError(err);
        return;
      }
      setBindings({ ...bindings, ptt: next });
      setRecording(false);
      setError(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [recording, bindings, setBindings]);

  // Test: show when the talk key is held. Sends nothing by itself.
  useEffect(() => {
    if (recording) {
      setHeld(false);
      return;
    }
    const down = (e: KeyboardEvent) => {
      if (!e.repeat && matchesBinding(e, current)) setHeld(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === current.code) setHeld(false);
    };
    const blur = () => setHeld(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
      setHeld(false);
    };
  }, [recording, current]);

  function choose(b: Binding) {
    const err = validateBinding('ptt', b, { ...bindings, ptt: b });
    if (err) {
      setError(err);
      return;
    }
    setBindings({ ...bindings, ptt: b });
    setError(null);
  }

  const label = bindingLabel(current);

  return (
    <div className="field ptt-picker">
      <div className="ptt-row">
        <div>
          <span>{t('pttKeyLabel')}</span>
          <p className="hint">{t('pttKeyNote')}</p>
        </div>
        <kbd dir="ltr" className={recording ? 'ptt-cap waiting' : 'ptt-cap'}>
          {recording ? '…' : label}
        </kbd>
      </div>

      <div className="ptt-actions">
        <button
          type="button"
          className="btn"
          onClick={() => {
            setError(null);
            setRecording((r) => !r);
          }}
        >
          {recording ? t('pttCancel') : t('shortcutChange')}
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setRecording(false);
            setError(null);
            setBindings({ ...bindings, ptt: DEFAULT_BINDINGS.ptt });
          }}
        >
          {t('pttDefault')}
        </button>
      </div>

      {recording && <p className="hint" role="status">{t('pttWaiting')}</p>}

      <div className="ptt-presets" role="group" aria-label={t('pttQuickPick')}>
        <span className="hint">{t('pttQuickPick')}</span>
        {PRESETS.map((p) => (
          <button
            key={p.code}
            type="button"
            dir="ltr"
            className={bindingLabel(p) === label ? 'ptt-chip on' : 'ptt-chip'}
            onClick={() => choose(p)}
          >
            {bindingLabel(p)}
          </button>
        ))}
      </div>

      {error && <p className="hint ptt-error" role="alert">{t(`shortcutErr_${error}` as const)}</p>}

      <div className={held ? 'ptt-test on' : 'ptt-test'} role="status">
        {held ? t('pttTestHeld') : t('pttTestIdle')}
      </div>
      <p className="hint">{t('pttTestNote')}</p>
      <p className="hint">{t('pttTestConnected')}</p>
    </div>
  );
}
