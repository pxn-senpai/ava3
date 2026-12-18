import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { fontStack, useSettings } from '../settings';
import type { UiFont } from '../settings';
import { addCustomFont, FontFailure, removeCustomFont } from '../lib/fonts';
import type { FontError } from '../lib/fonts';
import type { Key } from '../i18n';

const BUILT_IN: { id: UiFont; name: Key; note: Key }[] = [
  { id: 'vazir', name: 'fontNameVazir', note: 'fontNoteVazir' },
  { id: 'noto-sans', name: 'fontNameSans', note: 'fontNoteSans' },
  { id: 'noto-naskh', name: 'fontNameNaskh', note: 'fontNoteNaskh' },
];

const ERROR_KEY: Record<FontError, Key> = {
  type: 'fontErrType',
  size: 'fontErrSize',
  exists: 'fontErrExists',
  failed: 'fontErrFailed',
};

/** Font picker for the Appearance section: ready Persian fonts, plus fonts the user adds (desktop only). */
export function FontSettings() {
  const { t, uiFont, setUiFont } = useSettings();
  const input = useRef<HTMLInputElement>(null);
  const [custom, setCustom] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FontError | ''>('');
  const desktop = '__TAURI_INTERNALS__' in window;

  useEffect(() => {
    if (!desktop) return;
    invoke<string[]>('fonts_list')
      .then(setCustom)
      .catch(() => setCustom([]));
  }, [desktop]);

  async function pick(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const name = await addCustomFont(file);
      setCustom((list) => (list.includes(name) ? list : [...list, name].sort()));
      setUiFont(`custom:${name}`);
    } catch (e) {
      setError(e instanceof FontFailure ? e.code : 'failed');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }

  async function remove(name: string) {
    setError('');
    try {
      await removeCustomFont(name);
      setCustom((list) => list.filter((n) => n !== name));
      if (uiFont === `custom:${name}`) setUiFont('vazir');
    } catch {
      setError('failed');
    }
  }

  const option = (id: UiFont, label: string, note: string) => {
    const on = uiFont === id;
    return (
      <button
        key={id}
        type="button"
        role="radio"
        aria-checked={on}
        className={`font-opt${on ? ' on' : ''}`}
        onClick={() => setUiFont(id)}
      >
        <span className="font-head">
          <span className="font-name">{label}</span>
          <span className="font-note">{note}</span>
        </span>
        <span className="font-sample" style={{ fontFamily: fontStack(id) } as CSSProperties}>
          {t('fontSample')}
        </span>
      </button>
    );
  };

  return (
    <div className="font-box">
      <div className="theme-group">{t('fontGroupBuiltIn')}</div>
      <div role="radiogroup" aria-label={t('uiFont')} className="font-list">
        {BUILT_IN.map((o) => option(o.id, t(o.name), t(o.note)))}
      </div>

      {desktop && (
        <>
          <div className="theme-group">{t('fontMine')}</div>
          {custom.length === 0 && <p className="hint">{t('fontNone')}</p>}
          <div role="radiogroup" aria-label={t('fontMine')} className="font-list">
            {custom.map((name) => (
              <div key={name} className="font-row">
                {option(`custom:${name}`, name.replace(/\.[^.]+$/, ''), name)}
                <button type="button" className="font-del" onClick={() => void remove(name)}>
                  {t('fontRemove')}
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            className="font-add"
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            {busy ? t('fontAdding') : t('fontAdd')}
          </button>
          <p className="hint">{t('fontAddHint')}</p>
          <p className="hint">{t('fontLicenseNote')}</p>
          {error && <p className="hint bg-error" role="alert">{t(ERROR_KEY[error])}</p>}
          <input
            ref={input}
            type="file"
            accept=".ttf,.otf,.woff,.woff2"
            hidden
            onChange={(e) => void pick(e.target.files?.[0])}
          />
        </>
      )}
    </div>
  );
}
