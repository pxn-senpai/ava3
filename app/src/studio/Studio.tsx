// Ava 3 studio UI: a fresh interface (paper & ink), separate from the old app shell.
// It talks to the same bridge contract as before, so demo, browser and desktop connections work.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  ArrowRight,
  AudioLines,
  Check,
  ChevronDown,
  Hash,
  Headphones,
  HeadphoneOff,
  Lock,
  MessageCircle,
  Mic,
  MicOff,
  Monitor,
  MoonStar,
  Pencil,
  PhoneOff,
  Plus,
  RefreshCw,
  SendHorizontal,
  Settings,
  Sun,
  Trash2,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { getVersion } from '@tauri-apps/api/app';
import { check } from '@tauri-apps/plugin-updater';
import type { Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { IS_DESKTOP, listAudioDevices, useBridge } from '../bridge';
import { useSettings } from '../settings';
import type { Channel, Client, ConnectMode, Group, ServerConfig, ServerState } from '../types';
import { avatarColor, formatTime, hash, hasText, initial, roleColor, sortGroupsByRank, spacerLabel } from '../lib/util';
import { characterFor } from '../lib/characters';
import { loadDisplayName, saveDisplayName } from '../lib/profile';
import {
  DEFAULT_BINDINGS,
  bindingFromEvent,
  bindingLabel,
  matchesBinding,
  validateBinding,
} from '../lib/keys';
import type { Binding } from '../lib/keys';
import {
  OVERLAY_EVENT,
  OVERLAY_READY,
  buildOverlayState,
  comboFromEvent,
  comboLabel,
  loadOverlaySettings,
  onOverlaySettingsChange,
  saveOverlaySettings,
} from '../lib/overlay';
import type { OverlaySettings, OverlayState } from '../lib/overlay';
import { makeT } from './strings';
import type { T, UiLang } from './strings';

type ThemeMode = 'light' | 'dark' | 'system';
type Dialog = { kind: 'connect'; editing?: ServerConfig } | { kind: 'settings' } | null;

function readTheme(): ThemeMode {
  try {
    const v = localStorage.getItem('ava3.ui.theme');
    if (v === 'light' || v === 'dark' || v === 'system') return v;
  } catch {
    /* storage blocked: use light */
  }
  return 'light';
}

/** Big friendly avatar: server picture, character art, or a coloured letter tile. */
function Bubble({
  name,
  picture,
  size = 40,
  talking,
  dim,
  ring,
}: {
  name: string;
  picture?: string;
  size?: number;
  talking?: boolean;
  dim?: boolean;
  ring?: boolean;
}) {
  const cls = `st-av${talking ? ' is-talking' : ''}${dim ? ' is-dim' : ''}${ring ? ' is-ring' : ''}`;
  if (picture) {
    return <img className={cls} src={picture} alt="" style={{ width: size, height: size }} />;
  }
  return (
    <span
      className={`${cls} st-av--letter`}
      style={{ width: size, height: size, background: avatarColor(name), fontSize: Math.round(size * 0.42) }}
      aria-hidden="true"
    >
      {initial(name)}
    </span>
  );
}

function Brand({ t, compact }: { t: T; compact?: boolean }) {
  return (
    <span className={`st-brand${compact ? ' is-compact' : ''}`}>
      <span className="st-brand-mark" aria-hidden="true">
        <AudioLines size={compact ? 18 : 22} />
      </span>
      <span className="st-brand-text">
        <strong>{t('brand')}</strong>
        <small>{t('brandSub')}</small>
      </span>
    </span>
  );
}

function StatusPill({ status, t }: { status: ServerState['status']; t: T }) {
  const label =
    status === 'connected'
      ? t('connected')
      : status === 'connecting'
        ? t('connecting')
        : status === 'error'
          ? t('error')
          : t('disconnected');
  return (
    <span className={`st-status st-status--${status}`}>
      <i aria-hidden="true" />
      {label}
    </span>
  );
}

function ThemeIcon({ theme }: { theme: ThemeMode }) {
  if (theme === 'dark') return <MoonStar size={18} />;
  if (theme === 'system') return <Monitor size={18} />;
  return <Sun size={18} />;
}

function ModalShell({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="st-scrim" onClick={onClose}>
      <div
        className={`st-sheet${wide ? ' is-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="st-sheet-head">
          <h2>{title}</h2>
          <button type="button" className="st-icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </header>
        <div className="st-sheet-body">{children}</div>
        {footer && <footer className="st-sheet-foot">{footer}</footer>}
      </div>
    </div>
  );
}

function ConnectSheet({
  t,
  initial,
  onSubmit,
  onClose,
}: {
  t: T;
  initial?: ServerConfig;
  onSubmit: (config: ServerConfig) => void;
  onClose: () => void;
}) {
  const { lang } = useSettings();
  const [mode, setMode] = useState<ConnectMode>(
    initial?.mode ?? (IS_DESKTOP ? 'teamspeak' : 'demo'),
  );
  const [name, setName] = useState(initial?.name ?? '');
  const [address, setAddress] = useState(initial?.address ?? (initial?.mode === 'demo' || !initial ? 'demo.local' : ''));
  const [port, setPort] = useState(String(initial?.port ?? 9987));
  const [password, setPassword] = useState(initial?.password ?? '');
  const [remember, setRemember] = useState(initial?.rememberPassword ?? false);
  const sq = initial?.query;
  const [queryPort, setQueryPort] = useState(String(sq?.port ?? 10011));
  const [queryProtocol, setQueryProtocol] = useState<'raw' | 'ssh'>(sq?.protocol ?? 'raw');
  const [queryUser, setQueryUser] = useState(sq?.username ?? '');
  const [queryPass, setQueryPass] = useState(sq?.password ?? '');
  const [error, setError] = useState('');

  const changeMode = (next: ConnectMode) => {
    setMode(next);
    if (next === 'demo' && (!address || address === 'demo.local')) setAddress('demo.local');
    if (next === 'serverquery' && (!address || address === 'demo.local')) setAddress('team.example.com');
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    let host = address.trim();
    let portText = port;
    const match = /^([^:\s]+):(\d{1,5})$/.exec(host);
    if (match) {
      host = match[1];
      portText = match[2];
    }
    const portNum = Number(portText);
    const queryPortNum = Number(queryPort);
    if (!host) return setError('⚠ ' + t('address'));
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535)
      return setError('⚠ ' + t('port') + ' (1–65535)');
    if (mode === 'serverquery' && (!Number.isInteger(queryPortNum) || queryPortNum < 1 || queryPortNum > 65535))
      return setError('⚠ ' + t('queryPort') + ' (1–65535)');
    const fallbackName = t('guest');
    onSubmit({
      id: initial?.id ?? crypto.randomUUID(),
      mode,
      name: name.trim() || host,
      address: host,
      port: portNum,
      nickname: loadDisplayName() ?? initial?.nickname ?? fallbackName,
      password: password || undefined,
      rememberPassword: remember,
      query: {
        port: Number.isInteger(queryPortNum) ? queryPortNum : 10011,
        protocol: queryProtocol,
        username: queryUser.trim() || undefined,
        password: queryPass || undefined,
      },
    });
  };

  const demoMode = lang === 'fa' ? 'demo' : 'demo';

  return (
    <ModalShell
      title={initial ? t('editServer') : t('connectServer')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="st-btn ghost" onClick={onClose}>
            {t('cancel')}
          </button>
          <button type="submit" form="st-connect-form" className="st-btn primary">
            {initial ? t('save') : t('connect')}
          </button>
        </>
      }
    >
      <form id="st-connect-form" className="st-form" onSubmit={submit}>
        {!IS_DESKTOP ? (
          <>
            <label className="st-field">
              <span>{t('mode')}</span>
              <select value={mode} onChange={(e) => changeMode(e.target.value as ConnectMode)}>
                <option value={demoMode}>{t('modeDemo')}</option>
                <option value="serverquery">{t('modeQuery')}</option>
              </select>
            </label>
            <p className="st-hint">{mode === 'demo' ? t('demoHelp') : t('queryHelp')}</p>
          </>
        ) : (
          <p className="st-hint">{t('teamspeakHelp')}</p>
        )}

        <label className="st-field">
          <span>{t('name')}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Night Owls" />
        </label>

        <div className="st-field-row">
          <label className="st-field grow">
            <span>{t('address')}</span>
            <input
              dir="ltr"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder={mode === 'demo' ? 'demo.local' : 'ts.example.com'}
              spellCheck={false}
            />
          </label>
          <label className="st-field narrow">
            <span>{t('port')}</span>
            <input dir="ltr" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} />
          </label>
        </div>

        <label className="st-field">
          <span>{t('password')}</span>
          <input
            type="password"
            dir="ltr"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="off"
          />
        </label>

        {mode === 'serverquery' && (
          <fieldset className="st-fieldset">
            <legend>{t('advanced')}</legend>
            <div className="st-field-row">
              <label className="st-field narrow">
                <span>{t('queryPort')}</span>
                <input dir="ltr" inputMode="numeric" value={queryPort} onChange={(e) => setQueryPort(e.target.value)} />
              </label>
              <label className="st-field grow">
                <span>{t('queryProtocol')}</span>
                <select
                  value={queryProtocol}
                  onChange={(e) => {
                    const p = e.target.value as 'raw' | 'ssh';
                    setQueryProtocol(p);
                    setQueryPort(p === 'ssh' ? '10022' : '10011');
                  }}
                >
                  <option value="raw">Raw (10011)</option>
                  <option value="ssh">SSH (10022)</option>
                </select>
              </label>
            </div>
            <label className="st-field">
              <span>{t('queryUser')}</span>
              <input dir="ltr" value={queryUser} onChange={(e) => setQueryUser(e.target.value)} autoComplete="off" />
            </label>
            <label className="st-field">
              <span>{t('queryPass')}</span>
              <input
                type="password"
                dir="ltr"
                value={queryPass}
                onChange={(e) => setQueryPass(e.target.value)}
                autoComplete="off"
              />
            </label>
          </fieldset>
        )}

        <label className="st-check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          <span>{t('savePassword')}</span>
        </label>

        {error && <p className="st-form-error">{error}</p>}
      </form>
    </ModalShell>
  );
}

const PTT_PRESETS: Binding[] = [
  { code: 'KeyV', ctrl: false, shift: false, alt: false },
  { code: 'Space', ctrl: false, shift: false, alt: false },
  { code: 'KeyX', ctrl: false, shift: false, alt: false },
  { code: 'F13', ctrl: false, shift: false, alt: false },
];

/** Version of the desktop app plus a button that checks GitHub and installs the new release. */
function UpdateCard({ t }: { t: T }) {
  const [version, setVersion] = useState('');
  const [phase, setPhase] = useState<'idle' | 'checking' | 'latest' | 'available' | 'installing' | 'failed'>('idle');
  const [update, setUpdate] = useState<Update | null>(null);
  const [found, setFound] = useState('');
  const [detail, setDetail] = useState('');

  useEffect(() => {
    if (!IS_DESKTOP) return;
    getVersion().then(setVersion).catch(() => setVersion(''));
  }, []);

  async function checkNow() {
    setPhase('checking');
    setDetail('');
    try {
      const result = await check();
      setUpdate(result);
      setFound(result?.version ?? '');
      setPhase(result ? 'available' : 'latest');
    } catch (e) {
      setPhase('failed');
      setDetail(String(e));
    }
  }

  async function install() {
    if (!update) return;
    setPhase('installing');
    setDetail('');
    try {
      await update.downloadAndInstall();
      await relaunch();
    } catch (e) {
      setPhase('failed');
      setDetail(String(e));
    }
  }

  if (!IS_DESKTOP) {
    return (
      <div className="st-upd">
        <span className="st-upd-text">{t('updWebOnly')}</span>
      </div>
    );
  }

  const busy = phase === 'checking' || phase === 'installing';
  let status = '';
  if (phase === 'latest') status = t('updLatest');
  else if (phase === 'available') status = `${t('updAvailable')} ${found}`;
  else if (phase === 'installing') status = t('updInstalling');
  else if (phase === 'failed') status = t('updFailed');

  return (
    <div className="st-upd">
      <div className="st-upd-head">
        <strong>{t('updTitle')}</strong>
        <span className="st-upd-ver">
          {t('updVersion')} <bdi dir="ltr">{version || '—'}</bdi>
        </span>
      </div>
      {status && <span className="st-upd-text">{status}</span>}
      {phase === 'failed' && detail && (
        <span className="st-upd-detail" dir="ltr">
          {detail}
        </span>
      )}
      <div className="st-upd-actions">
        {phase === 'available' ? (
          <button type="button" className="st-btn primary" onClick={install} disabled={busy}>
            {t('updInstall')}
          </button>
        ) : (
          <button type="button" className="st-btn" onClick={checkNow} disabled={busy}>
            {phase === 'checking' ? t('updChecking') : t('updCheck')}
          </button>
        )}
      </div>
      <p className="st-hint">{t('updNote')}</p>
    </div>
  );
}

function SettingsSheet({
  t,
  L,
  theme,
  onTheme,
  onClose,
  onRename,
}: {
  t: T;
  L: UiLang;
  theme: ThemeMode;
  onTheme: (m: ThemeMode) => void;
  onClose: () => void;
  onRename: (name: string) => void;
}) {
  const {
    setLang,
    transmit,
    setTransmit,
    audioInput,
    audioOutput,
    setAudioInput,
    setAudioOutput,
    voiceThreshold,
    setVoiceThreshold,
    micGain,
    setMicGain,
    noiseSuppression,
    setNoiseSuppression,
    echoCancel,
    setEchoCancel,
    micHighPass,
    setMicHighPass,
    noiseAmount,
    setNoiseAmount,
    speakerVolume,
    setSpeakerVolume,
    soundVolume,
    setSoundVolume,
    speakerLimiter,
    setSpeakerLimiter,
    sounds,
    setSounds,
    bindings,
    setBindings,
  } = useSettings();
  const [tab, setTab] = useState<'general' | 'audio' | 'about'>('general');
  const [name, setName] = useState(() => loadDisplayName() ?? '');
  const [saved, setSaved] = useState(false);
  const [devices, setDevices] = useState<{ inputs: string[]; outputs: string[] }>({ inputs: [], outputs: [] });
  const [recording, setRecording] = useState(false);
  const [pttErr, setPttErr] = useState<string | null>(null);
  const [ov, setOv] = useState<OverlaySettings>(loadOverlaySettings);
  const [ovRec, setOvRec] = useState(false);
  const ptt = bindings.ptt;

  useEffect(() => {
    if (!IS_DESKTOP) return;
    void listAudioDevices().then(setDevices);
  }, []);

  // Listen for the new talk key while recording. Esc cancels and stays in the dialog.
  useEffect(() => {
    if (!recording) return;
    const timer = window.setTimeout(() => {
      setRecording(false);
      setPttErr(null);
    }, 10000);
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.code === 'Escape') {
        setRecording(false);
        setPttErr(null);
        return;
      }
      const next = bindingFromEvent(e);
      if (!next) return;
      const err = validateBinding('ptt', next, { ...bindings, ptt: next });
      if (err) {
        setPttErr(err === 'pttPlain' ? t('pttPlainError') : t('pttConflict'));
        return;
      }
      setBindings({ ...bindings, ptt: next });
      setRecording(false);
      setPttErr(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [recording, bindings, setBindings, t]);

  const choosePtt = (b: Binding) => {
    const err = validateBinding('ptt', b, { ...bindings, ptt: b });
    if (err) {
      setPttErr(err === 'pttPlain' ? t('pttPlainError') : t('pttConflict'));
      return;
    }
    setBindings({ ...bindings, ptt: b });
    setPttErr(null);
  };

  const updateOverlay = (next: OverlaySettings) => {
    setOv(next);
    saveOverlaySettings(next);
  };

  // Record a new overlay key combo. It must include Ctrl, Alt, Shift or Super.
  useEffect(() => {
    if (!ovRec) return;
    const timer = window.setTimeout(() => setOvRec(false), 10000);
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setOvRec(false);
        return;
      }
      const combo = comboFromEvent(e);
      if (!combo) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      updateOverlay({ ...ov, combo });
      setOvRec(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ovRec, ov]);

  const saveName = () => {
    const clean = name.trim();
    if (!clean) return;
    onRename(clean);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <ModalShell title={t('settings')} onClose={onClose} wide>
      <div className="st-set-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'general'}
          className={`st-choice${tab === 'general' ? ' is-on' : ''}`}
          onClick={() => setTab('general')}
        >
          {t('tabGeneral')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'audio'}
          className={`st-choice${tab === 'audio' ? ' is-on' : ''}`}
          onClick={() => setTab('audio')}
        >
          {t('tabAudio')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'about'}
          className={`st-choice${tab === 'about' ? ' is-on' : ''}`}
          onClick={() => setTab('about')}
        >
          {t('tabAbout')}
        </button>
      </div>

      {tab === 'general' && (
        <>
          <section className="st-set-sec">
            <h3>{t('language')}</h3>
            <div className="st-choice-row">
              <button
                type="button"
                className={`st-choice${L === 'fa' ? ' is-on' : ''}`}
                onClick={() => setLang('fa')}
              >
                {t('persian')}
              </button>
              <button
                type="button"
                className={`st-choice${L === 'en' ? ' is-on' : ''}`}
                onClick={() => setLang('en')}
              >
                {t('english')}
              </button>
            </div>
          </section>

          <section className="st-set-sec">
            <h3>{t('appearance')}</h3>
            <div className="st-choice-row">
              {(['light', 'dark', 'system'] as ThemeMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`st-choice${theme === m ? ' is-on' : ''}`}
                  onClick={() => onTheme(m)}
                >
                  {m === 'light' ? t('light') : m === 'dark' ? t('dark') : t('system')}
                </button>
              ))}
            </div>
          </section>

          <section className="st-set-sec">
            <h3>{t('profile')}</h3>
            <label className="st-field">
              <span>{t('displayName')}</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={30} />
            </label>
            <p className="st-hint">{t('displayNameHint')}</p>
            <div className="st-set-actions">
              <button type="button" className="st-btn primary small" onClick={saveName} disabled={!name.trim()}>
                {saved ? <Check size={16} /> : null}
                {saved ? t('savedName') : t('save')}
              </button>
            </div>
          </section>

          {IS_DESKTOP && (
            <section className="st-set-sec">
              <h3>{t('overlay')}</h3>
              <label className="st-toggle-row">
                <span>{t('overlayEnable')}</span>
                <input
                  type="checkbox"
                  checked={ov.enabled}
                  onChange={(e) => updateOverlay({ ...ov, enabled: e.target.checked })}
                />
              </label>
              <div className="st-key-row">
                <span>{t('overlayKey')}</span>
                <kbd dir="ltr" className={`st-keycap${ovRec ? ' is-waiting' : ''}`}>
                  {ovRec ? '…' : ov.combo ? comboLabel(ov.combo) : t('overlayNone')}
                </kbd>
                <button type="button" className="st-btn small" onClick={() => setOvRec((r) => !r)}>
                  {ovRec ? t('cancel') : t('pttChange')}
                </button>
              </div>
              <p className="st-hint">{t('overlayNote')}</p>
            </section>
          )}
        </>
      )}

      {tab === 'audio' && (
        <>
          <section className="st-set-sec">
            <h3>{t('devices')}</h3>
            <label className="st-field">
              <span>{t('microphone')}</span>
              <select value={audioInput} onChange={(e) => setAudioInput(e.target.value)}>
                <option value="">{t('systemDefault')}</option>
                {devices.inputs.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label className="st-field">
              <span>{t('speaker')}</span>
              <select value={audioOutput} onChange={(e) => setAudioOutput(e.target.value)}>
                <option value="">{t('systemDefault')}</option>
                {devices.outputs.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            {!IS_DESKTOP && <p className="st-hint">{t('devicesHint')}</p>}
          </section>

          <section className="st-set-sec">
            <h3>{t('transmitMode')}</h3>
            <div className="st-choice-row">
              {(['voice', 'ptt'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`st-choice${transmit === m ? ' is-on' : ''}`}
                  onClick={() => setTransmit(m)}
                >
                  {m === 'voice' ? t('transmitVoice') : t('transmitPtt')}
                </button>
              ))}
            </div>
            {transmit === 'ptt' ? (
              <div className="st-ptt">
                <div className="st-key-row">
                  <span>{t('pttKey')}</span>
                  <kbd dir="ltr" className={`st-keycap${recording ? ' is-waiting' : ''}`}>
                    {recording ? '…' : bindingLabel(ptt)}
                  </kbd>
                  <button
                    type="button"
                    className="st-btn small"
                    onClick={() => {
                      setPttErr(null);
                      setRecording((r) => !r);
                    }}
                  >
                    {recording ? t('cancel') : t('pttChange')}
                  </button>
                  <button
                    type="button"
                    className="st-btn ghost small"
                    onClick={() => {
                      setRecording(false);
                      setPttErr(null);
                      setBindings({ ...bindings, ptt: DEFAULT_BINDINGS.ptt });
                    }}
                  >
                    {t('pttDefault')}
                  </button>
                </div>
                {recording && (
                  <p className="st-hint" role="status">
                    {t('pttWaiting')}
                  </p>
                )}
                <div className="st-presets">
                  {PTT_PRESETS.map((p) => (
                    <button
                      key={p.code}
                      type="button"
                      dir="ltr"
                      className={`st-preset${bindingLabel(p) === bindingLabel(ptt) ? ' is-on' : ''}`}
                      onClick={() => choosePtt(p)}
                    >
                      {bindingLabel(p)}
                    </button>
                  ))}
                </div>
                {pttErr && (
                  <p className="st-hint st-ptt-error" role="alert">
                    {pttErr}
                  </p>
                )}
              </div>
            ) : (
              <div className="st-slider-row">
                <div className="st-slider-head">
                  <span>{t('voiceThreshold')}</span>
                  <b dir="ltr">{voiceThreshold} dB</b>
                </div>
                <input
                  type="range"
                  min={-70}
                  max={-10}
                  step={1}
                  value={voiceThreshold}
                  aria-label={t('voiceThreshold')}
                  onChange={(e) => setVoiceThreshold(Number(e.target.value))}
                />
              </div>
            )}
          </section>

          <section className="st-set-sec">
            <h3>{t('microphone')}</h3>
            <div className="st-slider-row">
              <div className="st-slider-head">
                <span>{t('micGain')}</span>
                <b dir="ltr">{micGain}%</b>
              </div>
              <input
                type="range"
                min={0}
                max={400}
                step={5}
                value={micGain}
                aria-label={t('micGain')}
                onChange={(e) => setMicGain(Number(e.target.value))}
              />
            </div>
            <label className="st-toggle-row">
              <span>{t('noiseSuppression')}</span>
              <input
                type="checkbox"
                checked={noiseSuppression}
                onChange={(e) => setNoiseSuppression(e.target.checked)}
              />
            </label>
            <div className="st-slider-row">
              <div className="st-slider-head">
                <span>{t('noiseAmount')}</span>
                <b dir="ltr">{noiseAmount}%</b>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={noiseAmount}
                disabled={!noiseSuppression}
                aria-label={t('noiseAmount')}
                onChange={(e) => setNoiseAmount(Number(e.target.value))}
              />
            </div>
            <label className="st-toggle-row">
              <span>{t('echoCancel')}</span>
              <input type="checkbox" checked={echoCancel} onChange={(e) => setEchoCancel(e.target.checked)} />
            </label>
            <label className="st-toggle-row">
              <span>{t('micHighPass')}</span>
              <input type="checkbox" checked={micHighPass} onChange={(e) => setMicHighPass(e.target.checked)} />
            </label>
          </section>

          <section className="st-set-sec">
            <h3>{t('speaker')}</h3>
            <div className="st-slider-row">
              <div className="st-slider-head">
                <span>{t('speakerVolume')}</span>
                <b dir="ltr">{speakerVolume}%</b>
              </div>
              <input
                type="range"
                min={0}
                max={200}
                step={5}
                value={speakerVolume}
                aria-label={t('speakerVolume')}
                onChange={(e) => setSpeakerVolume(Number(e.target.value))}
              />
            </div>
            <label className="st-toggle-row">
              <span>{t('speakerLimiter')}</span>
              <input
                type="checkbox"
                checked={speakerLimiter}
                onChange={(e) => setSpeakerLimiter(e.target.checked)}
              />
            </label>
            <label className="st-toggle-row">
              <span>{t('soundsLabel')}</span>
              <input type="checkbox" checked={sounds} onChange={(e) => setSounds(e.target.checked)} />
            </label>
            <div className="st-slider-row">
              <div className="st-slider-head">
                <span>{t('soundVolume')}</span>
                <b dir="ltr">{soundVolume}%</b>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={soundVolume}
                aria-label={t('soundVolume')}
                onChange={(e) => setSoundVolume(Number(e.target.value))}
              />
            </div>
            <p className="st-hint">{t('audioDesktopHint')}</p>
          </section>
        </>
      )}

      {tab === 'about' && (
        <section className="st-set-sec">
          <h3>{t('about')}</h3>
          <p className="st-hint">{t('aboutText')}</p>
          <UpdateCard t={t} />
        </section>
      )}
    </ModalShell>
  );
}

/** One room row plus its children, so nested rooms line up under their parent. */
function RoomTree({
  channels,
  parentId,
  selectedId,
  selfChannelId,
  occupants,
  collapsed,
  onToggle,
  onPick,
  t,
}: {
  channels: Channel[];
  parentId: number;
  selectedId: number | null;
  selfChannelId: number | undefined;
  occupants: Map<number, Client[]>;
  collapsed: Set<number>;
  onToggle: (id: number) => void;
  onPick: (ch: Channel) => void;
  t: T;
}) {
  const rows = channels.filter((c) => c.parentId === parentId).sort((a, b) => a.order - b.order || a.id - b.id);
  return (
    <>
      {rows.map((c) => {
        if (c.isSpacer) {
          const raw = spacerLabel(c.name);
          // Decoration-only spacers (lines, stars, boxes) become a thin divider instead of text.
          const label = hasText(raw) ? raw : '';
          const kids = channels.filter((k) => k.parentId === c.id);
          if (!label && kids.length === 0) {
            return <span key={c.id} className="st-group-line" aria-hidden="true" />;
          }
          return (
            <div key={c.id} className="st-room-group">
              {label ? (
                <span className="st-group-label">
                  <i aria-hidden="true" />
                  <b dir="auto">{label}</b>
                  <i aria-hidden="true" />
                </span>
              ) : (
                <span className="st-group-line" aria-hidden="true" />
              )}
              {kids.length > 0 && (
                <div className="st-kids">
                  <RoomTree
                    channels={channels}
                    parentId={c.id}
                    selectedId={selectedId}
                    selfChannelId={selfChannelId}
                    occupants={occupants}
                    collapsed={collapsed}
                    onToggle={onToggle}
                    onPick={onPick}
                    t={t}
                  />
                </div>
              )}
            </div>
          );
        }
        const inside = selfChannelId === c.id;
        const selected = selectedId === c.id;
        const kids = channels.filter((k) => k.parentId === c.id);
        const hasKids = kids.length > 0;
        const closed = collapsed.has(c.id);
        const count = occupants.get(c.id)?.length ?? 0;
        return (
          <div key={c.id} className="st-node">
            <div className="st-room-row">
              {hasKids ? (
                <button
                  type="button"
                  className={`st-branch-btn${closed ? ' is-closed' : ''}`}
                  onClick={() => onToggle(c.id)}
                  aria-expanded={!closed}
                  aria-label={`${closed ? '+' : '−'} ${c.name}`}
                >
                  <ChevronDown size={14} />
                </button>
              ) : (
                <span className="st-branch-gap" aria-hidden="true" />
              )}
              <button
                type="button"
                className={`st-room${selected ? ' is-selected' : ''}${inside ? ' is-inside' : ''}${count > 0 ? ' has-people' : ''}`}
                onClick={() => onPick(c)}
              >
                <span className="st-room-icon" aria-hidden="true">
                  {c.password ? <Lock size={14} /> : <Volume2 size={14} />}
                </span>
                <span dir="auto" className="st-room-name">{c.name}</span>
                {inside && <span className="st-room-me" title={t('youAreHere')} />}
                {count > 0 && <span className="st-room-count">{count}</span>}
              </button>
            </div>
            {hasKids && !closed && (
              <div className="st-kids">
                <RoomTree
                  channels={channels}
                  parentId={c.id}
                  selectedId={selectedId}
                  selfChannelId={selfChannelId}
                  occupants={occupants}
                  collapsed={collapsed}
                  onToggle={onToggle}
                  onPick={onPick}
                  t={t}
                />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

export function Studio() {
  const {
    lang,
    setLang,
    transmit,
    audioInput,
    audioOutput,
    voiceThreshold,
    micGain,
    noiseSuppression,
    echoCancel,
    micHighPass,
    noiseAmount,
    speakerVolume,
    speakerLimiter,
    bindings,
  } = useSettings();
  const L: UiLang = lang === 'en' ? 'en' : 'fa';
  const t = useMemo(() => makeT(L), [L]);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const showToast = useCallback((message: string) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3500);
  }, []);

  const { servers, bridgeUp, connect, disconnect, upsert, remove, send, noteChannel, notePrivate } = useBridge(showToast);

  const [theme, setThemeState] = useState<ThemeMode>(readTheme);
  const [sysDark, setSysDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const on = (e: MediaQueryListEvent) => setSysDark(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const dark = theme === 'dark' || (theme === 'system' && sysDark);
  const setTheme = useCallback((m: ThemeMode) => {
    setThemeState(m);
    try {
      localStorage.setItem('ava3.ui.theme', m);
    } catch {
      /* storage blocked */
    }
  }, []);
  const cycleTheme = () => setTheme(theme === 'light' ? 'dark' : theme === 'dark' ? 'system' : 'light');

  useEffect(() => {
    document.title = L === 'fa' ? 'اوا ۳ | ava 3' : 'ava 3';
  }, [L]);

  const list = useMemo(() => Object.values(servers), [servers]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [selected, setSelected] = useState<Record<string, number>>({});
  const [pmWith, setPmWith] = useState<number | null>(null);
  const [pane, setPane] = useState<'chat' | 'members'>('chat');
  const [roomsOpen, setRoomsOpen] = useState(false);
  const [sideOpen, setSideOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [roomQuery, setRoomQuery] = useState('');

  const active = activeId ? servers[activeId] : undefined;
  const snap = active?.snapshot;
  const self = snap?.clients.find((c) => c.isSelf);
  const sortedGroups = useMemo<Group[]>(() => sortGroupsByRank(snap?.groups ?? []), [snap?.groups]);

  useEffect(() => {
    if (activeId && !servers[activeId]) setActiveId(null);
  }, [activeId, servers]);

  // Reset the open private chat, drawers and room search when switching servers.
  useEffect(() => {
    setPmWith(null);
    setRoomsOpen(false);
    setSideOpen(false);
    setRoomQuery('');
  }, [activeId]);

  const channelId = useMemo(() => {
    if (!active || !snap) return null;
    const picked = selected[active.config.id];
    if (picked && snap.channels.some((c) => c.id === picked && !c.isSpacer)) return picked;
    if (self && snap.channels.some((c) => c.id === self.channelId)) return self.channelId;
    return snap.channels.find((c) => !c.isSpacer)?.id ?? null;
  }, [active, snap, selected, self]);
  const chatChannel = snap?.channels.find((c) => c.id === channelId) ?? null;
  const selfChannel = snap?.channels.find((c) => c.id === self?.channelId) ?? null;
  const inRoom = snap?.clients.filter((c) => c.channelId === self?.channelId) ?? [];

  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  useEffect(() => setCollapsed(new Set()), [activeId]);
  const toggleRoom = useCallback((id: number) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const occupants = useMemo(() => {
    const map = new Map<number, Client[]>();
    for (const c of snap?.clients ?? []) {
      const list = map.get(c.channelId);
      if (list) list.push(c);
      else map.set(c.channelId, [c]);
    }
    return map;
  }, [snap?.clients]);

  const pictures = useMemo(() => {
    const map: Record<number, string> = {};
    for (const c of snap?.clients ?? []) {
      const pic = active?.avatars?.[c.id];
      if (pic) map[c.id] = pic;
      else if (c.avatarKey) map[c.id] = characterFor(c.avatarKey);
    }
    return map;
  }, [active?.avatars, snap?.clients]);

  const readOnly = !IS_DESKTOP && active?.config.mode === 'serverquery';
  const canInteract = active?.status === 'connected' && !readOnly;

  const groupOf = (c: Client): Group | undefined => sortedGroups.find((g) => c.groupIds.includes(g.id));

  const connectNamed = useCallback(
    (config: ServerConfig) => {
      const nickname = loadDisplayName() ?? (config.nickname || (L === 'fa' ? t('guest') : 'Guest'));
      connect({ ...config, nickname });
    },
    [connect, L, t],
  );

  const submitConfig = (config: ServerConfig) => {
    upsert(config);
    setDialog(null);
    setActiveId(config.id);
    connectNamed(config);
  };

  const quickDemo = () => {
    const nickname = loadDisplayName() ?? (L === 'fa' ? 'مهمان' : 'Guest');
    // A fixed id keeps one demo entry in the server list when the button is used again.
    submitConfig({
      id: 'demo-night-club',
      mode: 'demo',
      name: 'Night Club (demo)',
      address: 'night-club.demo',
      port: 9987,
      nickname,
      query: { port: 10011, protocol: 'raw' },
    });
  };

  const flatRooms = useMemo(() => {
    // Room names often use styled letters (𝐑𝐨𝐨𝐦, 𝘗𝘶𝘣𝘭𝘪𝘤). NFKC turns them back into normal letters for search.
    const norm = (s: string) => s.normalize('NFKC').toLowerCase();
    const q = norm(roomQuery.trim());
    if (!q || !snap) return [];
    return snap.channels
      .filter((c) => !c.isSpacer && norm(c.name).includes(q))
      .sort((a, b) => a.order - b.order || a.id - b.id)
      .slice(0, 60);
  }, [snap, roomQuery]);

  const pickRoom = (ch: Channel) => {
    if (!active) return;
    setSelected((s) => ({ ...s, [active.config.id]: ch.id }));
    setPmWith(null);
    setPane('chat');
    setRoomsOpen(false);
    setRoomQuery('');
    if (!canInteract) return;
    if (self?.channelId === ch.id) return;
    if (ch.password) {
      showToast(t('joinLocked'));
      return;
    }
    const count = snap?.clients.filter((c) => c.channelId === ch.id).length ?? 0;
    if (ch.maxClients && count >= ch.maxClients) {
      showToast(t('joinFull'));
      return;
    }
    send({ type: 'joinChannel', connId: active.config.id, channelId: ch.id });
  };

  const toggleMic = () => {
    if (!active || !self || !canInteract) return;
    send({ type: 'setSelfState', connId: active.config.id, inputMuted: !self.inputMuted });
  };
  const toggleDeaf = () => {
    if (!active || !self || !canInteract) return;
    const next = !self.outputMuted;
    send({
      type: 'setSelfState',
      connId: active.config.id,
      outputMuted: next,
      ...(next ? { inputMuted: true } : {}),
    });
  };
  const leaveServer = () => {
    if (!active) return;
    disconnect(active.config.id);
    setActiveId(null);
  };

  // Keyboard shortcuts for mute and deafen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Do not change the mic while typing in a field or while a dialog is open.
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
      if (dialog) return;
      if (matchesBinding(e, bindings.mute)) {
        e.preventDefault();
        toggleMic();
      } else if (matchesBinding(e, bindings.deafen)) {
        e.preventDefault();
        toggleDeaf();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, self, canInteract, bindings.mute, bindings.deafen, dialog]);

  // The last desktop connection keeps voice settings even after going to another screen.
  const [voiceConnId, setVoiceConnId] = useState<string | null>(null);
  useEffect(() => {
    if (IS_DESKTOP && active?.status === 'connected' && active.config.mode !== 'demo') setVoiceConnId(active.config.id);
  }, [active]);
  const voiceConn = voiceConnId ? servers[voiceConnId] : undefined;
  const liveDesktopId =
    IS_DESKTOP && voiceConn?.status === 'connected' && voiceConn.config.mode !== 'demo'
      ? voiceConn.config.id
      : null;

  // Send the talk mode, audio levels and devices to the live desktop connection.
  useEffect(() => {
    if (!liveDesktopId) return;
    send({
      type: 'setTransmit',
      connId: liveDesktopId,
      mode: transmit === 'ptt' ? { kind: 'ptt' } : { kind: 'voice', thresholdDb: voiceThreshold },
    });
  }, [liveDesktopId, transmit, voiceThreshold, send]);
  useEffect(() => {
    if (!liveDesktopId) return;
    send({ type: 'setMicGain', connId: liveDesktopId, gain: micGain / 100 });
  }, [liveDesktopId, micGain, send]);
  useEffect(() => {
    if (!liveDesktopId) return;
    send({ type: 'setNoiseSuppression', connId: liveDesktopId, on: noiseSuppression });
  }, [liveDesktopId, noiseSuppression, send]);
  useEffect(() => {
    if (!liveDesktopId) return;
    send({ type: 'setEchoCancel', connId: liveDesktopId, on: echoCancel });
  }, [liveDesktopId, echoCancel, send]);
  useEffect(() => {
    if (!liveDesktopId) return;
    send({ type: 'setMicHighPass', connId: liveDesktopId, on: micHighPass });
  }, [liveDesktopId, micHighPass, send]);
  useEffect(() => {
    if (!liveDesktopId) return;
    send({ type: 'setNoiseAmount', connId: liveDesktopId, amount: noiseAmount / 100 });
  }, [liveDesktopId, noiseAmount, send]);
  useEffect(() => {
    if (!liveDesktopId) return;
    send({ type: 'setSpeakerVolume', connId: liveDesktopId, volume: speakerVolume / 100 });
  }, [liveDesktopId, speakerVolume, send]);
  useEffect(() => {
    if (!liveDesktopId) return;
    send({ type: 'setSpeakerLimiter', connId: liveDesktopId, on: speakerLimiter });
  }, [liveDesktopId, speakerLimiter, send]);
  useEffect(() => {
    if (!liveDesktopId) return;
    send({ type: 'setAudioDevices', connId: liveDesktopId, input: audioInput || null, output: audioOutput || null });
  }, [liveDesktopId, audioInput, audioOutput, send]);

  // The push-to-talk key is registered for the whole system, only in push-to-talk mode.
  useEffect(() => {
    if (!IS_DESKTOP) return;
    const code = transmit === 'ptt' ? bindings.ptt.code : null;
    invoke('ptt_set_key', { code }).catch(() => showToast(t('pttKeyUnavailable')));
  }, [transmit, bindings.ptt.code, showToast, t]);

  // Hold the talk key to send voice while the input mode is push-to-talk.
  useEffect(() => {
    if (!liveDesktopId || transmit !== 'ptt') return;
    let held = false;
    const setDown = (down: boolean) => {
      if (down === held) return;
      held = down;
      send({ type: 'ptt', connId: liveDesktopId, down });
    };
    const onDown = (e: KeyboardEvent) => {
      if (e.repeat || !matchesBinding(e, bindings.ptt)) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
      if (dialog) return;
      // Stop Space from clicking a focused button while it is held to talk.
      if (e.code === 'Space' || tag === 'BUTTON' || tag === 'A') e.preventDefault();
      setDown(true);
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.code === bindings.ptt.code) setDown(false);
    };
    const onBlur = () => setDown(false);
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    let unlistenGlobal: (() => void) | undefined;
    let cancelled = false;
    if (IS_DESKTOP) {
      void listen<boolean>('ptt-global', (e) => setDown(e.payload)).then((fn) => {
        if (cancelled) fn();
        else unlistenGlobal = fn;
      });
    }
    return () => {
      cancelled = true;
      unlistenGlobal?.();
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
      setDown(false);
    };
  }, [liveDesktopId, transmit, send, bindings.ptt, dialog]);

  // Game overlay: follow its settings and send the room list to the overlay window.
  const [overlayCfg, setOverlayCfg] = useState<OverlaySettings>(loadOverlaySettings);
  useEffect(() => onOverlaySettingsChange(() => setOverlayCfg(loadOverlaySettings())), []);
  useEffect(() => {
    if (!IS_DESKTOP) return;
    invoke('overlay_set_hotkey', { combo: overlayCfg.enabled ? overlayCfg.combo : null }).catch(() =>
      showToast(t('overlayKeyUnavailable')),
    );
    invoke('overlay_set_enabled', { on: overlayCfg.enabled }).catch(() => {});
  }, [overlayCfg, showToast, t]);
  useEffect(() => {
    if (!IS_DESKTOP || !overlayCfg.enabled) return;
    const sendOverlay = () => {
      const data: OverlayState = buildOverlayState(servers) ?? { server: '', channel: '', people: [] };
      void emit(OVERLAY_EVENT, data);
    };
    sendOverlay();
    let stopped = false;
    let off: (() => void) | undefined;
    listen(OVERLAY_READY, sendOverlay).then((u) => {
      if (stopped) u();
      else off = u;
    });
    return () => {
      stopped = true;
      off?.();
    };
  }, [servers, overlayCfg.enabled]);

  // Server-wide messages are stored under channel 0. Show them with the chat of every
  // channel, so they stay visible after switching channels and do not belong to one room.
  const chatMessages =
    pmWith !== null
      ? active?.privateMessages?.[pmWith] ?? []
      : channelId
        ? [...(active?.messages[0] ?? []), ...(active?.messages[channelId] ?? [])].sort((a, b) => a.ts - b.ts)
        : [];
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatMessages.length, chatChannel?.id, pmWith, pane]);

  const sendMessage = () => {
    const text = draft.trim();
    if (!text || !active || !canInteract) return;
    if (pmWith !== null) {
      send({ type: 'sendPrivate', connId: active.config.id, clientId: pmWith, text });
      if (IS_DESKTOP) notePrivate(active.config.id, pmWith, text);
    } else if (channelId) {
      send({ type: 'sendMessage', connId: active.config.id, channelId, text });
      if (IS_DESKTOP) noteChannel(active.config.id, channelId, text);
    }
    setDraft('');
  };

  const openDm = (clientId: number) => {
    setPmWith(clientId);
    setPane('chat');
    setSideOpen(true);
  };
  const dmName = pmWith !== null ? snap?.clients.find((c) => c.id === pmWith)?.nickname ?? '' : '';

  const renameAll = (name: string) => {
    saveDisplayName(name);
    // Only save the new name. Reconnecting here would kick you out of the room.
    for (const s of list) upsert({ ...s.config, nickname: name });
  };

  return (
    <div className={`st-app${dark ? '' : ' is-light'}`} data-theme={dark ? 'dark' : 'light'}>
      <div className="st-backdrop" aria-hidden="true" />

      {!bridgeUp && (
        <div className="st-banner" role="alert">
          <strong>{t('bridgeDown')}</strong>
        </div>
      )}

      {!active && (
        <div className="st-home-shell">
          <aside className="st-rail">
            <div className="st-rail-brand">
              <Brand t={t} compact />
            </div>
            <nav className="st-rail-nav" aria-label={t('myServers')}>
              <button type="button" className="st-rail-btn is-active" aria-current="page">
                <AudioLines size={17} />
                <span>{t('navServers')}</span>
                <span className="st-rail-num">{list.length}</span>
              </button>
              <button type="button" className="st-rail-btn" onClick={() => setDialog({ kind: 'connect' })}>
                <Plus size={17} />
                <span>{t('addServer')}</span>
              </button>
              <button type="button" className="st-rail-btn" onClick={() => setDialog({ kind: 'settings' })}>
                <Settings size={17} />
                <span>{t('settings')}</span>
              </button>
            </nav>
            <div className="st-rail-foot">
              <button type="button" className="st-chip-btn" onClick={() => setLang(L === 'fa' ? 'en' : 'fa')}>
                {L === 'fa' ? 'EN' : 'فا'}
              </button>
              <button type="button" className="st-icon-btn" onClick={cycleTheme} title={t('appearance')} aria-label={t('appearance')}>
                <ThemeIcon theme={theme} />
              </button>
            </div>
          </aside>

          <main className="st-home-main">
            <header className="st-page-head">
              <div className="st-page-title">
                <h1>{t('myServers')}</h1>
                <p>{t('serversHint')}</p>
              </div>
              <div className="st-page-actions">
                {!IS_DESKTOP && (
                  <button type="button" className="st-btn ghost small" onClick={quickDemo}>
                    <AudioLines size={15} />
                    {t('tryDemo')}
                  </button>
                )}
                <button type="button" className="st-btn primary small" onClick={() => setDialog({ kind: 'connect' })}>
                  <Plus size={15} />
                  {t('addServer')}
                </button>
              </div>
            </header>

            {list.length === 0 ? (
              <div className="st-empty">
                <span className="st-empty-mark" aria-hidden="true">
                  <Plus size={24} />
                </span>
                <div>
                  <h2>{t('noServersTitle')}</h2>
                  <p>{t('noServersText')}</p>
                </div>
                <div className="st-empty-actions">
                  <button type="button" className="st-btn primary small" onClick={() => setDialog({ kind: 'connect' })}>
                    <Plus size={15} />
                    {t('addServer')}
                  </button>
                  {!IS_DESKTOP && (
                    <button type="button" className="st-btn ghost small" onClick={quickDemo}>
                      <AudioLines size={15} />
                      {t('tryDemo')}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="st-server-list">
                {list.map((s) => {
                  const hue = hash(s.config.name || s.config.address) % 360;
                  const live = s.status === 'connected' || s.status === 'connecting';
                  return (
                    <article key={s.config.id} className="st-server-row">
                      <span
                        className="st-monogram small"
                        style={{ background: `hsl(${hue} 72% 62%)` }}
                        aria-hidden="true"
                      >
                        {initial(s.config.name || s.config.address)}
                      </span>
                      <div className="st-server-meta">
                        <h3>{s.config.name || s.config.address}</h3>
                        <span dir="ltr" className="st-server-addr">
                          {s.config.address}:{s.config.port}
                        </span>
                      </div>
                      <StatusPill status={s.status} t={t} />
                      <span className="st-spacer" />
                      {live ? (
                        <button type="button" className="st-btn primary small" onClick={() => setActiveId(s.config.id)}>
                          {t('open')}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="st-btn primary small"
                          onClick={() => {
                            setActiveId(s.config.id);
                            connectNamed(s.config);
                          }}
                        >
                          <RefreshCw size={14} />
                          {t('connect')}
                        </button>
                      )}
                      <button
                        type="button"
                        className="st-icon-btn small"
                        title={t('edit')}
                        aria-label={t('edit')}
                        onClick={() => setDialog({ kind: 'connect', editing: s.config })}
                      >
                        <Pencil size={15} />
                      </button>
                      <button
                        type="button"
                        className="st-icon-btn small danger"
                        title={t('remove')}
                        aria-label={t('remove')}
                        onClick={() => remove(s.config.id)}
                      >
                        <Trash2 size={15} />
                      </button>
                      {s.status === 'error' && s.message && <p className="st-server-err">{s.message}</p>}
                    </article>
                  );
                })}
              </div>
            )}
          </main>
        </div>
      )}

      {active && (
        <div className="st-studio">
          <header className="st-top st-top--studio">
            <div className="st-head-left">
              <button type="button" className="st-brand-btn" onClick={() => setActiveId(null)} title={t('myServers')}>
                <Brand t={t} compact />
              </button>
              <span className="st-head-sep" aria-hidden="true" />
              <span
                className="st-monogram small"
                style={{ background: `hsl(${hash(active.config.name || active.config.address) % 360} 72% 62%)` }}
                aria-hidden="true"
              >
                {initial(active.config.name || active.config.address)}
              </span>
              <div className="st-head-meta">
                <strong>{snap?.server.name || active.config.name}</strong>
                <StatusPill status={active.status} t={t} />
              </div>
            </div>
            <div className="st-top-actions">
              <button
                type="button"
                className="st-icon-btn st-only-rooms"
                onClick={() => setRoomsOpen((o) => !o)}
                title={t('rooms')}
                aria-label={t('rooms')}
              >
                <Hash size={18} />
              </button>
              <button
                type="button"
                className="st-icon-btn st-only-side"
                onClick={() => setSideOpen((o) => !o)}
                title={pane === 'chat' ? t('chat') : t('members')}
                aria-label={pane === 'chat' ? t('chat') : t('members')}
              >
                {pane === 'chat' ? <MessageCircle size={18} /> : <Users size={18} />}
              </button>
              <button type="button" className="st-chip-btn" onClick={() => setLang(L === 'fa' ? 'en' : 'fa')}>
                {L === 'fa' ? 'EN' : 'فا'}
              </button>
              <button type="button" className="st-icon-btn" onClick={cycleTheme} title={t('appearance')} aria-label={t('appearance')}>
                <ThemeIcon theme={theme} />
              </button>
              <button
                type="button"
                className="st-icon-btn"
                onClick={() => setDialog({ kind: 'settings' })}
                title={t('settings')}
                aria-label={t('settings')}
              >
                <Settings size={18} />
              </button>
              <button type="button" className="st-btn ghost small st-leave-btn" onClick={leaveServer}>
                <PhoneOff size={15} />
                {t('leaveServer')}
              </button>
            </div>
          </header>

          {active.status === 'error' && (
            <div className="st-banner error" role="alert">
              <strong>{t('error')}:</strong> <span>{active.message}</span>
              <button type="button" className="st-btn primary small" onClick={() => connectNamed(active.config)}>
                <RefreshCw size={14} />
                {t('reconnect')}
              </button>
            </div>
          )}

          <div className="st-grid">
            <aside className={`st-rooms${roomsOpen ? ' is-open' : ''}`} aria-label={t('rooms')}>
              <div className="st-rooms-head">
                <h2>{t('rooms')}</h2>
                <span className="st-count">{snap ? snap.channels.filter((c) => !c.isSpacer).length : 0}</span>
              </div>
              <label className="st-room-search">
                <Hash size={14} aria-hidden="true" />
                <input
                  value={roomQuery}
                  onChange={(e) => setRoomQuery(e.target.value)}
                  placeholder={t('searchRooms')}
                  aria-label={t('searchRooms')}
                  dir="auto"
                />
                {roomQuery && (
                  <button type="button" onClick={() => setRoomQuery('')} aria-label={t('close')}>
                    <X size={13} />
                  </button>
                )}
              </label>
              <nav className="st-room-list">
                {roomQuery.trim() ? (
                  flatRooms.length === 0 ? (
                    <p className="st-side-empty">{t('noRoomFound')}</p>
                  ) : (
                    flatRooms.map((c) => {
                      const inside = self?.channelId === c.id;
                      const selected = pmWith === null && channelId === c.id;
                      const count = occupants.get(c.id)?.length ?? 0;
                      return (
                        <div key={c.id} className="st-node">
                          <div className="st-room-row">
                            <span className="st-branch-gap" aria-hidden="true" />
                            <button
                              type="button"
                              className={`st-room${selected ? ' is-selected' : ''}${inside ? ' is-inside' : ''}${count > 0 ? ' has-people' : ''}`}
                              onClick={() => pickRoom(c)}
                            >
                              <span className="st-room-icon" aria-hidden="true">
                                {c.password ? <Lock size={14} /> : <Volume2 size={14} />}
                              </span>
                              <span dir="auto" className="st-room-name">{c.name}</span>
                              {inside && <span className="st-room-me" title={t('youAreHere')} />}
                              {count > 0 && <span className="st-room-count">{count}</span>}
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )
                ) : snap ? (
                  <RoomTree
                    channels={snap.channels}
                    parentId={0}
                    selectedId={pmWith === null ? channelId : null}
                    selfChannelId={self?.channelId}
                    occupants={occupants}
                    collapsed={collapsed}
                    onToggle={toggleRoom}
                    onPick={pickRoom}
                    t={t}
                  />
                ) : (
                  <p className="st-side-empty">{t('connecting')}</p>
                )}
              </nav>
              {selfChannel && (
                <div className="st-rooms-foot">
                  <span className="st-rooms-foot-chip">
                    <i aria-hidden="true" />
                    {t('youAreHere')}:
                    <b dir="auto">{selfChannel.name}</b>
                  </span>
                </div>
              )}
            </aside>

            <main className="st-stage">
              {snap && selfChannel ? (
                <>
                  <div className="st-stage-head">
                    <div>
                      <span className="st-kicker">{t('inRoom')}</span>
                      <h1 dir="auto">{selfChannel.name}</h1>
                      {selfChannel.topic && <p dir="auto">{selfChannel.topic}</p>}
                    </div>
                    <div className="st-stage-stat">
                      <strong>{inRoom.length}</strong>
                      <span>{t('roomCount')}</span>
                    </div>
                  </div>

                  <div className="st-tiles" role="list">
                    {inRoom.map((c) => {
                      const g = groupOf(c);
                      const pic = pictures[c.id];
                      return (
                        <div
                          key={c.id}
                          role="listitem"
                          className={`st-tile${c.talking ? ' is-talking' : ''}${c.isSelf ? ' is-self' : ''}${c.inputMuted || c.outputMuted ? ' is-muted' : ''}`}
                        >
                          <div className="st-tile-av">
                            <Bubble name={c.nickname} picture={pic} size={92} talking={c.talking} dim={!!c.inputMuted} />
                            {c.talking && <span className="st-tile-wave" aria-hidden="true" />}
                          </div>
                          <strong dir="auto" className="st-tile-name">{c.nickname}</strong>
                          <div className="st-tile-tags">
                            {c.isSelf && <span className="st-tag me">{t('you')}</span>}
                            {g && (
                              <span className="st-tag" style={{ borderColor: roleColor(g, sortedGroups) }}>
                                <i style={{ background: roleColor(g, sortedGroups) }} aria-hidden="true" />
                                {g.name}
                              </span>
                            )}
                            {c.inputMuted && (
                              <span className="st-tag mute" title={t('muted')}>
                                <MicOff size={13} /> {t('muted')}
                              </span>
                            )}
                            {c.outputMuted && (
                              <span className="st-tag mute" title={t('deafened')}>
                                <VolumeX size={13} /> {t('deafened')}
                              </span>
                            )}
                            {c.away && <span className="st-tag">{t('away')}</span>}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="st-dock" role="toolbar" aria-label={t('inRoom')}>
                    <button
                      type="button"
                      className={`st-dock-btn${self?.inputMuted ? ' is-off' : ''}`}
                      onClick={toggleMic}
                      title={self?.inputMuted ? t('micOff') : t('micOn')}
                      aria-label={self?.inputMuted ? t('micOff') : t('micOn')}
                      disabled={!canInteract}
                    >
                      {self?.inputMuted ? <MicOff size={20} /> : <Mic size={20} />}
                    </button>
                    <button
                      type="button"
                      className={`st-dock-btn${self?.outputMuted ? ' is-off' : ''}`}
                      onClick={toggleDeaf}
                      title={self?.outputMuted ? t('soundOff') : t('soundOn')}
                      aria-label={self?.outputMuted ? t('soundOff') : t('soundOn')}
                      disabled={!canInteract}
                    >
                      {self?.outputMuted ? <HeadphoneOff size={20} /> : <Headphones size={20} />}
                    </button>
                    <span className="st-dock-sep" aria-hidden="true" />
                    <span className="st-dock-room">
                      <Bubble name={self?.nickname ?? active.config.nickname} picture={self ? pictures[self.id] : undefined} size={26} />
                      <span>
                        <strong dir="auto">{self?.nickname ?? active.config.nickname}</strong>
                        <small dir="auto">{selfChannel.name}</small>
                      </span>
                    </span>
                    <span className="st-dock-sep" aria-hidden="true" />
                    <button
                      type="button"
                      className="st-dock-btn is-leave"
                      onClick={leaveServer}
                      title={t('leaveServer')}
                      aria-label={t('leaveServer')}
                    >
                      <PhoneOff size={20} />
                    </button>
                  </div>
                </>
              ) : (
                <div className="st-stage-loading">
                  {active.status === 'error' ? (
                    <>
                      <strong>{t('error')}</strong>
                      <p>{active.message ?? ''}</p>
                      <button type="button" className="st-btn primary small" onClick={() => connectNamed(active.config)}>
                        <RefreshCw size={14} />
                        {t('reconnect')}
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="st-spinner" aria-hidden="true" />
                      <p>{t('connecting')}</p>
                    </>
                  )}
                </div>
              )}
            </main>

            <aside className={`st-side${sideOpen ? ' is-open' : ''}`} aria-label={t('chat')}>
              <div className="st-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={pane === 'chat'}
                  className={`st-tab${pane === 'chat' ? ' is-on' : ''}`}
                  onClick={() => setPane('chat')}
                >
                  <MessageCircle size={15} />
                  {t('chat')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={pane === 'members'}
                  className={`st-tab${pane === 'members' ? ' is-on' : ''}`}
                  onClick={() => setPane('members')}
                >
                  <Users size={15} />
                  {t('members')}
                  <span className="st-tab-num">{snap?.clients.length ?? 0}</span>
                </button>
              </div>

              {pane === 'chat' && (
                <>
                  <div className="st-chat-head">
                    {pmWith !== null ? (
                      <>
                        <button
                          type="button"
                          className="st-icon-btn small st-back-arrow"
                          onClick={() => setPmWith(null)}
                          aria-label={t('back')}
                          title={t('back')}
                        >
                          <ArrowRight size={16} />
                        </button>
                        <div>
                          <span className="st-kicker">{t('privateChat')}</span>
                          <strong dir="auto">{dmName || '—'}</strong>
                        </div>
                      </>
                    ) : (
                      <div>
                        <span className="st-kicker">{chatChannel ? t('chat') : ''}</span>
                        <strong dir="auto">{chatChannel ? `${chatChannel.name}` : t('pickRoom')}</strong>
                      </div>
                    )}
                    {readOnly && <span className="st-tag">{t('modeQuery')}</span>}
                  </div>

                  <div className="st-messages" ref={listRef}>
                    {chatMessages.length === 0 ? (
                      <div className="st-chat-empty">
                        <Hash size={20} />
                        <strong>{pmWith !== null ? t('noMessages') : chatChannel ? t('emptyRoom') : t('pickRoom')}</strong>
                        {pmWith === null && chatChannel && <p>{t('emptyRoomHint')}</p>}
                      </div>
                    ) : (
                      chatMessages.map((m) => {
                        const mine = m.fromSelf || (self && m.from.id === self.id);
                        return (
                          <div key={m.id} className={`st-msg${mine ? ' is-mine' : ''}`}>
                            <Bubble name={m.from.nickname} size={34} />
                            <div className="st-msg-main">
                              <div className="st-msg-meta">
                                <strong dir="auto">{mine ? t('you') : m.from.nickname}</strong>
                                <time dateTime={new Date(m.ts).toISOString()}>{formatTime(m.ts, L)}</time>
                              </div>
                              <p dir="auto">{m.text}</p>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  <form
                    className="st-composer"
                    onSubmit={(e) => {
                      e.preventDefault();
                      sendMessage();
                    }}
                  >
                    <input
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      placeholder={canInteract ? t('writeMessage') : t('modeQuery')}
                      disabled={!canInteract}
                      aria-label={t('writeMessage')}
                      dir="auto"
                    />
                    <button
                      type="submit"
                      className="st-send-btn"
                      disabled={!canInteract || !draft.trim()}
                      aria-label={t('send')}
                      title={t('send')}
                    >
                      <SendHorizontal size={18} className="st-dir-icon" />
                    </button>
                  </form>
                </>
              )}

              {pane === 'members' && (
                <div className="st-members">
                  {[...(snap?.clients ?? [])]
                    .sort((a, b) => Number(!!b.isSelf) - Number(!!a.isSelf) || a.nickname.localeCompare(b.nickname))
                    .map((c) => {
                      const g = groupOf(c);
                      return (
                        <div key={c.id} className={`st-member${c.talking ? ' is-talking' : ''}`}>
                          <Bubble
                            name={c.nickname}
                            picture={pictures[c.id]}
                            size={38}
                            talking={c.talking}
                            dim={!!c.inputMuted}
                          />
                          <div className="st-member-main">
                            <strong>
                              {c.nickname}
                              {c.isSelf && <span className="st-tag me">{t('you')}</span>}
                            </strong>
                            <span dir="auto">
                              {g ? (
                                <span className="st-member-role">
                                  <i style={{ background: roleColor(g, sortedGroups) }} aria-hidden="true" />
                                  {g.name}
                                </span>
                              ) : (
                                snap?.channels.find((ch) => ch.id === c.channelId)?.name ?? ''
                              )}
                            </span>
                          </div>
                          <span className="st-member-flags">
                            {c.inputMuted && <MicOff size={14} aria-label={t('muted')} />}
                            {c.outputMuted && <VolumeX size={14} aria-label={t('deafened')} />}
                          </span>
                          {!c.isSelf && canInteract && (
                            <button
                              type="button"
                              className="st-icon-btn small"
                              onClick={() => openDm(c.id)}
                              title={t('privateChat')}
                              aria-label={t('privateChat')}
                            >
                              <MessageCircle size={15} />
                            </button>
                          )}
                        </div>
                      );
                    })}
                </div>
              )}
            </aside>

            {(roomsOpen || sideOpen) && (
              <button
                type="button"
                className="st-drawer-scrim"
                aria-label={t('close')}
                onClick={() => {
                  setRoomsOpen(false);
                  setSideOpen(false);
                }}
              />
            )}
          </div>
        </div>
      )}

      {dialog?.kind === 'connect' && (
        <ConnectSheet
          key={dialog.editing?.id ?? 'new'}
          t={t}
          initial={dialog.editing}
          onSubmit={submitConfig}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'settings' && (
        <SettingsSheet
          t={t}
          L={L}
          theme={theme}
          onTheme={setTheme}
          onClose={() => setDialog(null)}
          onRename={renameAll}
        />
      )}

      {toast && (
        <div className="st-toast" role="status" dir="auto">
          {toast}
        </div>
      )}
    </div>
  );
}
