import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { LIVE_CHANGED, LiveFailure, clearLive, loadLive, saveLive } from '../lib/livewall';
import { useSettings } from '../settings';
import { BackgroundFailure, removeBackground, saveBackground, type BackgroundSlot } from '../lib/background';

/** Background picture controls for the Appearance section (desktop only). */
export function BackgroundSettings() {
  const { t, bgUrl, setBgUrl, bgDim, setBgDim, bgBlur, setBgBlur, bgSame, setBgSame, bgServerUrl, setBgServerUrl, bgServerDim, setBgServerDim, bgServerBlur, setBgServerBlur } = useSettings();
  const [error, setError] = useState('');

  return (
    <div className="field bg-settings">
      <span>{t('bgTitle')}</span>
      <p className="hint">{t('bgNote')}</p>

      <label className="bg-same">
        <span>{t('bgSame')}</span>
        <input type="checkbox" checked={bgSame} onChange={(e) => setBgSame(e.target.checked)} />
      </label>

      <BgSlot
        slot="home"
        title={t('bgHome')}
        hint={t('bgHomeHint')}
        url={bgUrl}
        setUrl={setBgUrl}
        dim={bgDim}
        setDim={setBgDim}
        blur={bgBlur}
        setBlur={setBgBlur}
        setError={setError}
      />

      {bgSame ? (
        <p className="hint">{t('bgSameHint')}</p>
      ) : (
        <BgSlot
          slot="server"
          title={t('bgServer')}
          hint={t('bgServerHint')}
          url={bgServerUrl}
          setUrl={setBgServerUrl}
          dim={bgServerDim}
          setDim={setBgServerDim}
          blur={bgServerBlur}
          setBlur={setBgServerBlur}
          setError={setError}
        />
      )}

      {error && <p className="hint bg-error" role="alert">{error}</p>}
    </div>
  );
}

interface SlotProps {
  slot: BackgroundSlot;
  title: string;
  hint: string;
  url: string | null;
  setUrl: (url: string | null) => void;
  dim: number;
  setDim: (v: number) => void;
  blur: number;
  setBlur: (v: number) => void;
  setError: Dispatch<SetStateAction<string>>;
}

/** One place's picture with its own darkness and blur. */
function BgSlot({ slot, title, hint, url, setUrl, dim, setDim, blur, setBlur, setError }: SlotProps) {
  const { t } = useSettings();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [hasLive, setHasLive] = useState(false);
  const liveInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const check = () => void loadLive(slot).then((b) => setHasLive(!!b));
    check();
    window.addEventListener(LIVE_CHANGED, check);
    return () => window.removeEventListener(LIVE_CHANGED, check);
  }, [slot]);

  async function pickLive(file: File | undefined) {
    if (!file || busy) return;
    setBusy(true);
    setError('');
    try {
      await saveLive(file, slot);
    } catch (err) {
      const code = err instanceof LiveFailure ? err.code : 'failed';
      setError(code === 'type' ? t('liveErrType') : t('liveErrFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function pick(file: File | undefined) {
    if (!file || busy) return;
    setBusy(true);
    setError('');
    try {
      setUrl(await saveBackground(file, slot));
    } catch (err) {
      const code = err instanceof BackgroundFailure ? err.code : 'failed';
      setError(code === 'type' ? t('bgErrType') : code === 'size' ? t('bgErrSize') : t('bgErrFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    await removeBackground(slot);
    setUrl(null);
    setError('');
  }

  return (
    <div className="bg-slot">
      <div className="bg-slot-head">
        <span>{title}</span>
        <small>{hint}</small>
      </div>

      {url ? (
        <>
          <div className="bg-preview" style={{ backgroundImage: `url("${url}")` }} />
          <div className="bg-actions">
            <button type="button" className="btn" disabled={busy} onClick={() => input.current?.click()}>
              {t('bgChange')}
            </button>
            <button type="button" className="btn danger" onClick={() => void remove()}>
              {t('bgRemove')}
            </button>
          </div>
        </>
      ) : (
        <div className="bg-empty">
          <span>{t('bgDrop')}</span>
          <small>{t('bgFormats')}</small>
          <button type="button" className="btn primary" disabled={busy} onClick={() => input.current?.click()}>
            {t('bgChoose')}
          </button>
        </div>
      )}

      <div className="bg-live-row">
        <span>{t('liveTitle')}</span>
        <small>{t('liveHint')}</small>
        <div className="bg-actions">
          <button type="button" className="btn" disabled={busy} onClick={() => liveInput.current?.click()}>
            {hasLive ? t('liveChange') : t('liveChoose')}
          </button>
          {hasLive && (
            <button type="button" className="btn danger" onClick={() => void clearLive(slot)}>
              {t('liveRemove')}
            </button>
          )}
        </div>
        <input
          ref={liveInput}
          type="file"
          accept="video/*"
          hidden
          onChange={(e) => {
            void pickLive(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>

      <label className="bg-slider">
        <span>{t('bgDim')}</span>
        <input type="range" min={0} max={90} value={dim} onChange={(e) => setDim(Number(e.target.value))} />
        <output dir="ltr">{dim}%</output>
      </label>
      <label className="bg-slider">
        <span>{t('bgBlur')}</span>
        <input type="range" min={0} max={20} value={blur} onChange={(e) => setBlur(Number(e.target.value))} />
        <output dir="ltr">{blur}px</output>
      </label>
      <div className="bg-actions">
        <button
          type="button"
          className="btn ghost"
          onClick={() => {
            setDim(30);
            setBlur(6);
          }}
        >
          {t('bgReset')}
        </button>
      </div>

      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        onChange={(e) => {
          void pick(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
    </div>
  );
}
