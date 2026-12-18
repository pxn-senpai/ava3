import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { Keyboard, Mic, Volume2, Bell, RefreshCw, SlidersHorizontal, FileText, Lock, Palette } from 'lucide-react';
import { IS_DESKTOP, listAudioDevices } from '../bridge';
import { openLogsDir } from '../lib/logs';
import type { AudioDevices } from '../bridge';
import { useSettings } from '../settings';
import type { ChannelNotifySetting, TransmitSetting, UserStatus } from '../settings';
import type { Lang } from '../i18n';
import { Modal } from './Modal';
import { UpdateSection } from './UpdateSection';
import { VaultSettings } from './VaultSettings';
import { PttKeyPicker } from './PttKeyPicker';
import { OverlaySettings } from './OverlaySettings';
import { BackgroundSettings } from './BackgroundSettings';
import { ThemeGrid } from './ThemeGrid';
import { FontSettings } from './FontSettings';
import { ACTION_KEYS, DEFAULT_BINDINGS, bindingFromEvent, bindingLabel, validateBinding } from '../lib/keys';
import type { ActionKey, BindingError } from '../lib/keys';

// Lets the user change the mute, deafen and push-to-talk keys.
function ShortcutsEditor() {
  const { t, bindings, setBindings } = useSettings();
  const [recording, setRecording] = useState<ActionKey | null>(null);
  const [error, setError] = useState<BindingError | null>(null);

  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      // Stop here so the key does not also trigger the app or close the dialog.
      e.stopPropagation();
      if (e.code === 'Escape') {
        setRecording(null);
        setError(null);
        return;
      }
      const next = bindingFromEvent(e);
      // Only a modifier was pressed so far: wait for the real key.
      if (!next) return;
      const err = validateBinding(recording, next, { ...bindings, [recording]: next });
      if (err) {
        setError(err);
        return;
      }
      setBindings({ ...bindings, [recording]: next });
      setRecording(null);
      setError(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording, bindings, setBindings]);

  const labels: Record<ActionKey, string> = {
    mute: t('shortcutMute'),
    deafen: t('shortcutDeafen'),
    ptt: t('shortcutPtt'),
  };

  return (
    <div className="field">
      <span>{t('shortcuts')}</span>
      <ul className="shortcuts">
        {ACTION_KEYS.map((a) => (
          <li key={a}>
            <em>{labels[a]}</em>
            <kbd dir="ltr">{bindingLabel(bindings[a])}</kbd>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setError(null);
                setRecording(recording === a ? null : a);
              }}
            >
              {recording === a ? t('shortcutPress') : t('shortcutChange')}
            </button>
          </li>
        ))}
      </ul>
      {error && <p className="hint" role="alert">{t(`shortcutErr_${error}` as const)}</p>}
      <p className="hint">{t('setShortcutsHint')}</p>
      <button
        type="button"
        className="btn"
        onClick={() => {
          setRecording(null);
          setError(null);
          setBindings(DEFAULT_BINDINGS);
        }}
      >
        {t('shortcutReset')}
      </button>
    </div>
  );
}

export function SettingsDialog({ onClose, onClearPrivate }: { onClose: () => void; onClearPrivate?: () => void }) {
  // Two clicks needed to delete all private messages.
  const [clearArmed, setClearArmed] = useState(false);
  // Two clicks needed to reset all settings.
  const [resetArmed, setResetArmed] = useState(false);
  const [notifyDenied, setNotifyDenied] = useState(false);
  const {
    t,
    lang,
    setLang,
    status,
    setStatus,
    transmit,
    setTransmit,
    audioInput,
    audioOutput,
    setAudioInput,
    setAudioOutput,
    sounds,
    setSounds,
    desktopNotify,
    setDesktopNotify,
    resetSettings,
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
    iconStyle, setIconStyle, uiSize, setUiSize, trayStyle, setTrayStyle,
    glassBlur, setGlassBlur, glassOpacity, setGlassOpacity,
    shareRelay, setShareRelay,
  } = useSettings();
  const [section, setSection] = useState<'app' | 'appearance' | 'input' | 'output' | 'keys' | 'notify' | 'logs' | 'security' | 'advanced'>('app');
  // Start with Windows and close-to-tray only make sense on Windows.
  const IS_WINDOWS = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
  const {
    channelNotify, setChannelNotify, notifyJoin, setNotifyJoin, notifyLeave, setNotifyLeave,
    chatLog, setChatLog, debugLog, setDebugLog, logMaxMb, setLogMaxMb,
    autostart, setAutostart, closeToTray, setCloseToTray,
  } = useSettings();
  const [devices, setDevices] = useState<AudioDevices>({ inputs: [], outputs: [] });

  useEffect(() => {
    listAudioDevices().then(setDevices);
  }, []);

  const statuses: { id: UserStatus; label: string }[] = [
    { id: 'online', label: t('statusOnline') },
    { id: 'idle', label: t('statusIdle') },
    { id: 'dnd', label: t('statusDnd') },
    { id: 'invisible', label: t('statusInvisible') },
  ];

  const sections: { id: typeof section; label: string; icon: ReactNode }[] = [
    { id: 'app', label: t('setSecApp'), icon: <SlidersHorizontal size={15} /> },
    { id: 'appearance', label: t('setSecAppearance'), icon: <Palette size={15} /> },
    { id: 'input', label: t('setSecInput'), icon: <Mic size={15} /> },
    { id: 'output', label: t('setSecOutput'), icon: <Volume2 size={15} /> },
    { id: 'keys', label: t('shortcuts'), icon: <Keyboard size={15} /> },
    { id: 'notify', label: t('setSecNotify'), icon: <Bell size={15} /> },
    ...(IS_DESKTOP ? [{ id: 'logs' as const, label: t('setSecLogs'), icon: <FileText size={15} /> }] : []),
    ...(IS_DESKTOP ? [{ id: 'security' as const, label: t('setSecSecurity'), icon: <Lock size={15} /> }] : []),
    { id: 'advanced', label: t('setSecAdvanced'), icon: <RefreshCw size={15} /> },
  ];

  return (
    <Modal title={t('settings')} onClose={onClose} wide glass>
      <div className="st-wrap">
        <nav className="st-nav" aria-label={t('settings')}>
          {sections.map((x) => (
            <button
              key={x.id}
              type="button"
              className={section === x.id ? 'on' : ''}
              aria-current={section === x.id ? 'page' : undefined}
              onClick={() => setSection(x.id)}
            >
              {x.icon}
              {x.label}
            </button>
          ))}
        </nav>

        <div className="st-body form">
          {section === 'app' && (
            <>
              <div className="field">
                <span>{t('language')}</span>
                <div className="segmented" role="radiogroup" aria-label={t('language')}>
                  {(['fa', 'en'] as Lang[]).map((l) => (
                    <button
                      key={l}
                      type="button"
                      role="radio"
                      aria-checked={lang === l}
                      className={lang === l ? 'on' : ''}
                      onClick={() => setLang(l)}
                    >
                      {l === 'fa' ? t('language_fa') : t('language_en')}
                    </button>
                  ))}
                </div>
              </div>

              <div className="field">
                <span>{t('status')}</span>
                <div className="segmented wrap" role="radiogroup" aria-label={t('status')}>
                  {statuses.map((x) => (
                    <button
                      key={x.id}
                      type="button"
                      role="radio"
                      aria-checked={status === x.id}
                      className={status === x.id ? 'on' : ''}
                      onClick={() => setStatus(x.id)}
                    >
                      <i className={`dot ${x.id}`} />
                      {x.label}
                    </button>
                  ))}
                </div>
                <p className="hint">{t('statusLocalNote')}</p>
              </div>
              {IS_DESKTOP && IS_WINDOWS && (
                <>
                  <label className="select-row">
                    {t('autostart')}
                    <input type="checkbox" checked={autostart} onChange={(e) => setAutostart(e.target.checked)} />
                  </label>
                  <p className="hint">{t('autostartNote')}</p>
                  <label className="select-row">
                    {t('closeToTray')}
                    <input type="checkbox" checked={closeToTray} onChange={(e) => setCloseToTray(e.target.checked)} />
                  </label>
                  <p className="hint">{t('closeToTrayNote')}</p>
                </>
              )}
              {IS_DESKTOP && <OverlaySettings />}
            </>
          )}

          {section === 'appearance' && (
            <>
              <div className="field">
                <span>{t('theme')}</span>
                <ThemeGrid />
              </div>

              {IS_DESKTOP && <BackgroundSettings />}

              <div className="field">
                <span>{t('glass')}</span>
                <div className="glass-preview" aria-hidden="true">
                  <span className="glass-preview-card">
                    <span className="glass-preview-line" />
                    <span className="glass-preview-line short" />
                  </span>
                </div>
                <label className="select-row">
                  <span>
                    {t('glassBlur')}: <b dir="ltr">{glassBlur}px</b>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={40}
                    step={1}
                    value={glassBlur}
                    aria-label={t('glassBlur')}
                    onChange={(e) => setGlassBlur(Number(e.target.value))}
                  />
                </label>
                <label className="select-row">
                  <span>
                    {t('glassOpacity')}: <b dir="ltr">{glassOpacity}%</b>
                  </span>
                  <input
                    type="range"
                    min={20}
                    max={160}
                    step={5}
                    value={glassOpacity}
                    aria-label={t('glassOpacity')}
                    onChange={(e) => setGlassOpacity(Number(e.target.value))}
                  />
                </label>
                <p className="hint">{t('glassNote')}</p>
              </div>

              <div className="field">
                <span>{t('iconStyle')}</span>
                <div className="segmented wrap" role="radiogroup" aria-label={t('iconStyle')}>
                  <button
                    key="thin"
                    type="button"
                    role="radio"
                    aria-checked={iconStyle === 'thin'}
                    className={iconStyle === 'thin' ? 'on' : ''}
                    onClick={() => setIconStyle('thin')}
                  >
                    {t('iconThin')}
                  </button>
                  <button
                    key="normal"
                    type="button"
                    role="radio"
                    aria-checked={iconStyle === 'normal'}
                    className={iconStyle === 'normal' ? 'on' : ''}
                    onClick={() => setIconStyle('normal')}
                  >
                    {t('iconNormal')}
                  </button>
                  <button
                    key="bold"
                    type="button"
                    role="radio"
                    aria-checked={iconStyle === 'bold'}
                    className={iconStyle === 'bold' ? 'on' : ''}
                    onClick={() => setIconStyle('bold')}
                  >
                    {t('iconBold')}
                  </button>
                </div>
                <p className="hint">{t('iconStyleNote')}</p>
              </div>

              <div className="field">
                <span>{t('uiFont')}</span>
                <FontSettings />
              </div>

              <div className="field">
                <span>{t('uiSize')}</span>
                <div className="segmented wrap" role="radiogroup" aria-label={t('uiSize')}>
                  <button
                    key="small"
                    type="button"
                    role="radio"
                    aria-checked={uiSize === 'small'}
                    className={uiSize === 'small' ? 'on' : ''}
                    onClick={() => setUiSize('small')}
                  >
                    {t('sizeSmall')}
                  </button>
                  <button
                    key="medium"
                    type="button"
                    role="radio"
                    aria-checked={uiSize === 'medium'}
                    className={uiSize === 'medium' ? 'on' : ''}
                    onClick={() => setUiSize('medium')}
                  >
                    {t('sizeMedium')}
                  </button>
                  <button
                    key="large"
                    type="button"
                    role="radio"
                    aria-checked={uiSize === 'large'}
                    className={uiSize === 'large' ? 'on' : ''}
                    onClick={() => setUiSize('large')}
                  >
                    {t('sizeLarge')}
                  </button>
                </div>
              </div>

              {IS_DESKTOP && (
                <div className="field">
                  <span>{t('trayStyle')}</span>
                <div className="segmented wrap" role="radiogroup" aria-label={t('trayStyle')}>
                  <button
                    key="blue"
                    type="button"
                    role="radio"
                    aria-checked={trayStyle === 'blue'}
                    className={trayStyle === 'blue' ? 'on' : ''}
                    onClick={() => setTrayStyle('blue')}
                  >
                    {t('trayBlue')}
                  </button>
                  <button
                    key="gold"
                    type="button"
                    role="radio"
                    aria-checked={trayStyle === 'gold'}
                    className={trayStyle === 'gold' ? 'on' : ''}
                    onClick={() => setTrayStyle('gold')}
                  >
                    {t('trayGold')}
                  </button>
                  <button
                    key="green"
                    type="button"
                    role="radio"
                    aria-checked={trayStyle === 'green'}
                    className={trayStyle === 'green' ? 'on' : ''}
                    onClick={() => setTrayStyle('green')}
                  >
                    {t('trayGreen')}
                  </button>
                  <button
                    key="pink"
                    type="button"
                    role="radio"
                    aria-checked={trayStyle === 'pink'}
                    className={trayStyle === 'pink' ? 'on' : ''}
                    onClick={() => setTrayStyle('pink')}
                  >
                    {t('trayPink')}
                  </button>
                </div>
                  <p className="hint">{t('trayNote')}</p>
                </div>
              )}
            </>
          )}

          {section === 'input' && (
            <div className="field">
              <label className="select-row">
                {t('microphone')}
                <select value={audioInput} onChange={(e) => setAudioInput(e.target.value)}>
                  <option value="">{t('systemDefault')}</option>
                  {devices.inputs.map((n) => (
                    <option key={n} value={n}>{n}</option>
                  ))}
                </select>
              </label>
              <span>{t('transmitMode')}</span>
              <div className="segmented wrap" role="radiogroup" aria-label={t('transmitMode')}>
                {(['voice', 'ptt'] as TransmitSetting[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={transmit === m}
                    className={transmit === m ? 'on' : ''}
                    onClick={() => setTransmit(m)}
                  >
                    {m === 'voice' ? t('transmitVoice') : t('transmitPtt')}
                  </button>
                ))}
              </div>
              {transmit === 'ptt' && <PttKeyPicker />}
              {transmit === 'voice' && (
                <div className="select-row">
                  <span>
                    {t('voiceThreshold')}: <b dir="ltr">{voiceThreshold} dB</b>
                  </span>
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
              <p className="hint">{t('voiceThresholdNote')}</p>
              <div className="select-row">
                <span>
                  {t('micGain')}: <b dir="ltr">{micGain}%</b>
                </span>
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
              <p className="hint">{t('micGainNote')}</p>
              <label className="select-row">
                {t('noiseSuppression')}
                <input
                  type="checkbox"
                  checked={noiseSuppression}
                  onChange={(e) => setNoiseSuppression(e.target.checked)}
                />
              </label>
              <p className="hint">{t('noiseSuppressionNote')}</p>
              <label className="select-row">
                {t('echoCancel')}
                <input
                  type="checkbox"
                  checked={echoCancel}
                  onChange={(e) => setEchoCancel(e.target.checked)}
                />
              </label>
              <p className="hint">{t('echoCancelNote')}</p>
              <div className="select-row">
                <span>
                  {t('noiseAmount')}: <b dir="ltr">{noiseAmount}%</b>
                </span>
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
              <p className="hint">{t('noiseAmountNote')}</p>
              <label className="select-row">
                {t('micHighPass')}
                <input
                  type="checkbox"
                  checked={micHighPass}
                  onChange={(e) => setMicHighPass(e.target.checked)}
                />
              </label>
              <p className="hint">{t('micHighPassNote')}</p>
              <p className="hint">{t('audioNote')}</p>
            </div>
          )}

          {section === 'output' && (
            <div className="field">
              <label className="select-row">
                {t('speaker')}
                <select value={audioOutput} onChange={(e) => setAudioOutput(e.target.value)}>
                  <option value="">{t('systemDefault')}</option>
                  {devices.outputs.map((n) => (
                    <option key={n} value={n}>{n}</option>
                  ))}
                </select>
              </label>
              <p className="hint">{t('setVolumeHint')}</p>
              <div className="select-row">
                <span>
                  {t('speakerVolume')}: <b dir="ltr">{speakerVolume}%</b>
                </span>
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
              <p className="hint">{t('speakerVolumeNote')}</p>
              <label className="select-row">
                {t('speakerLimiter')}
                <input
                  type="checkbox"
                  checked={speakerLimiter}
                  onChange={(e) => setSpeakerLimiter(e.target.checked)}
                />
              </label>
              <p className="hint">{t('speakerLimiterNote')}</p>
              <div className="select-row">
                <span>
                  {t('soundVolume')}: <b dir="ltr">{soundVolume}%</b>
                </span>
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
              <p className="hint">{t('soundVolumeNote')}</p>
            </div>
          )}

          {section === 'keys' && <ShortcutsEditor />}

          {section === 'notify' && (
            <div className="field">
              <label className="select-row">
                {t('soundsLabel')}
                <input type="checkbox" checked={sounds} onChange={(e) => setSounds(e.target.checked)} />
              </label>
              <p className="hint">{t('soundsNote')}</p>
              <label className="select-row">
                {t('desktopNotify')}
                <input
                  type="checkbox"
                  checked={desktopNotify}
                  onChange={async (e) => {
                    const on = e.target.checked;
                    if (!on) {
                      setNotifyDenied(false);
                      setDesktopNotify(false);
                      return;
                    }
                    // Ask the system for permission the first time; without it nothing can show.
                    let permission: NotificationPermission = 'denied';
                    try {
                      permission = Notification.permission === 'granted'
                        ? 'granted'
                        : await Notification.requestPermission();
                    } catch {
                      permission = 'denied';
                    }
                    setNotifyDenied(permission !== 'granted');
                    setDesktopNotify(permission === 'granted');
                  }}
                />
              </label>
              <p className="hint">{notifyDenied ? t('desktopNotifyDenied') : t('desktopNotifyNote')}</p>
              <div className="field">
                <span>{t('channelNotify')}</span>
                <div className="segmented wrap" role="radiogroup" aria-label={t('channelNotify')}>
                  {(['mentions', 'all'] as ChannelNotifySetting[]).map((v) => (
                    <button
                      key={v}
                      type="button"
                      role="radio"
                      aria-checked={channelNotify === v}
                      className={channelNotify === v ? 'on' : ''}
                      onClick={() => setChannelNotify(v)}
                    >
                      {v === 'mentions' ? t('channelNotifyMentions') : t('channelNotifyAll')}
                    </button>
                  ))}
                </div>
              </div>
              <label className="select-row">
                {t('notifyJoin')}
                <input type="checkbox" checked={notifyJoin} onChange={(e) => setNotifyJoin(e.target.checked)} />
              </label>
              <label className="select-row">
                {t('notifyLeave')}
                <input type="checkbox" checked={notifyLeave} onChange={(e) => setNotifyLeave(e.target.checked)} />
              </label>
              <p className="hint">{t('notifyPopupNote')}</p>
            </div>
          )}

          {section === 'security' && IS_DESKTOP && <VaultSettings />}

          {section === 'logs' && IS_DESKTOP && (
            <div className="field">
              <label className="select-row">
                {t('chatLog')}
                <input type="checkbox" checked={chatLog} onChange={(e) => setChatLog(e.target.checked)} />
              </label>
              <p className="hint">{t('chatLogNote')}</p>
              <label className="select-row">
                {t('debugLog')}
                <input type="checkbox" checked={debugLog} onChange={(e) => setDebugLog(e.target.checked)} />
              </label>
              <p className="hint">{t('debugLogNote')}</p>
              <div className="field">
                <span>{t('logMax')}</span>
                <div className="segmented" role="radiogroup" aria-label={t('logMax')}>
                  {[5, 20, 50].map((mb) => (
                    <button
                      key={mb}
                      type="button"
                      role="radio"
                      aria-checked={logMaxMb === mb}
                      className={logMaxMb === mb ? 'on' : ''}
                      onClick={() => setLogMaxMb(mb)}
                    >
                      <span dir="ltr">{mb} MB</span>
                    </button>
                  ))}
                </div>
              </div>
              <button type="button" className="btn" onClick={() => openLogsDir()}>
                {t('openLogs')}
              </button>
            </div>
          )}

          {section === 'advanced' && (
            <div className="st-plain">
              {IS_DESKTOP && (
                <div className="field">
                  <span>{t('shareRelay')}</span>
                  <input
                    dir="ltr"
                    value={shareRelay}
                    placeholder="ws://192.168.1.10:8787"
                    aria-label={t('shareRelay')}
                    onChange={(e) => setShareRelay(e.target.value)}
                  />
                  <p className="hint">{t('shareRelayHint')}</p>
                </div>
              )}
              {onClearPrivate && (
                <div className="field">
                  <span>{t('privateData')}</span>
                  <button
                    type="button"
                    className={`btn${clearArmed ? ' armed-danger' : ''}`}
                    onClick={() => {
                      if (clearArmed) {
                        setClearArmed(false);
                        onClearPrivate();
                      } else {
                        setClearArmed(true);
                      }
                    }}
                    onBlur={() => setClearArmed(false)}
                  >
                    {clearArmed ? t('deleteConfirm') : t('clearAllPrivate')}
                  </button>
                  <p className="hint">{t('clearAllPrivateHint')}</p>
                </div>
              )}
              <div className="field">
                <span>{t('resetSettings')}</span>
                <button
                  type="button"
                  className={`btn${resetArmed ? ' armed-danger' : ''}`}
                  onClick={() => {
                    if (resetArmed) {
                      setResetArmed(false);
                      resetSettings();
                    } else {
                      setResetArmed(true);
                    }
                  }}
                  onBlur={() => setResetArmed(false)}
                >
                  {resetArmed ? t('deleteConfirm') : t('resetSettings')}
                </button>
                <p className="hint">{t('resetSettingsHint')}</p>
              </div>
              <UpdateSection />
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
