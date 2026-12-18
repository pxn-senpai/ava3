import { useEffect, useState } from 'react';
import { useSettings } from '../settings';
import { comboFromEvent, comboLabel, loadOverlaySettings, saveOverlaySettings } from '../lib/overlay';
import type { OverlaySettings as Cfg } from '../lib/overlay';

const MODIFIER_ONLY = ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'OS'];

/** Game overlay switch and its key. The key is recorded by pressing the combination. */
export function OverlaySettings() {
  const { t } = useSettings();
  const [cfg, setCfg] = useState<Cfg>(loadOverlaySettings);
  const [recording, setRecording] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  const save = (next: Cfg) => {
    saveOverlaySettings(next);
    setCfg(next);
  };

  // While recording, the next combination is taken. Esc cancels.
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape') {
        setRecording(false);
        setHint(null);
        return;
      }
      if (MODIFIER_ONLY.includes(e.key)) return; // wait for the real key
      const combo = comboFromEvent(e);
      if (!combo) {
        setHint(t('overlayNeedModifier'));
        return;
      }
      setRecording(false);
      setHint(null);
      save({ ...cfg, combo });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording, cfg, t]);

  return (
    <>
      <label className="select-row">
        {t('overlaySwitch')}
        <input type="checkbox" checked={cfg.enabled} onChange={(e) => save({ ...cfg, enabled: e.target.checked })} />
      </label>
      <p className="hint">{t('overlayNote')}</p>
      {cfg.enabled && (
        <div className="select-row">
          <span>{t('overlayKey')}</span>
          <div className="ov-keyrow">
            <button
              type="button"
              className={`btn small${recording ? ' primary' : ''}`}
              onClick={() => {
                setHint(null);
                setRecording(true);
              }}
            >
              {recording ? t('overlayRecord') : cfg.combo ? comboLabel(cfg.combo) : t('overlayNoKey')}
            </button>
            {cfg.combo && !recording && (
              <button type="button" className="btn small" onClick={() => save({ ...cfg, combo: null })}>
                {t('overlayClear')}
              </button>
            )}
          </div>
        </div>
      )}
      {hint && <p className="hint">{hint}</p>}
    </>
  );
}
