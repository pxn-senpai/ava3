import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { dictionaries } from './i18n';
import { setSoundsEnabled, setSoundsVolume } from './sounds';
import type { Key, Lang } from './i18n';
import { DEFAULT_BINDINGS, parseBindings } from './lib/keys';
import type { Bindings } from './lib/keys';
import { loadBackground } from './lib/background';
import { invoke } from '@tauri-apps/api/core';
import { customFamily, loadCustomFonts } from './lib/fonts';
import { DEFAULT_SIGNAL_URL } from './lib/screenshare-store';

export type ThemeSetting = 'dark' | 'light' | 'system' | 'amoled' | 'ocean' | 'persian' | 'aurora' | 'sakura' | 'forest' | 'sunset' | 'cyber' | 'paper' | 'lavender' | 'mint' | 'peach' | 'mono' | 'ruby' | 'volt' | 'terminal' | 'ember' | 'royal' | 'glass' | 'liquid';
/** Lines of icons inside the app: thin, normal (default) or bold. */
export type IconStyle = 'thin' | 'normal' | 'bold';
/** Font of the interface; 'default' keeps the font of the chosen theme. */
export type UiFont = 'vazir' | 'noto-sans' | 'noto-naskh' | `custom:${string}`;
/** Text size of the whole interface. */
export type UiSize = 'small' | 'medium' | 'large';
/** Color of the small tray icon next to the clock (desktop only). */
export type TrayStyle = 'blue' | 'gold' | 'green' | 'pink';

const ICON_STROKE: Record<IconStyle, string> = { thin: '1.25', normal: '2', bold: '2.75' };
const BUILT_IN_FONTS = ['vazir', 'noto-sans', 'noto-naskh'] as const;
const FONT_STACK: Record<(typeof BUILT_IN_FONTS)[number], string> = {
  vazir: "'Vazirmatn', system-ui, sans-serif",
  'noto-sans': "'Noto Sans Arabic', 'Vazirmatn', system-ui, sans-serif",
  'noto-naskh': "'Noto Naskh Arabic', 'Vazirmatn', serif",
};
/** The CSS font list for the chosen font; a custom font uses the family it was registered under. */
export function fontStack(v: UiFont): string {
  if (v.startsWith('custom:')) return `'${customFamily(v.slice(7))}', 'Vazirmatn', system-ui, sans-serif`;
  return FONT_STACK[v as (typeof BUILT_IN_FONTS)[number]] ?? FONT_STACK.vazir;
}
/** Reads the saved font; anything unknown falls back to Vazirmatn. */
function readFont(): UiFont {
  try {
    const raw = localStorage.getItem('hamseda.uiFont');
    if (raw && (BUILT_IN_FONTS as readonly string[]).includes(raw)) return raw as UiFont;
    if (raw && raw.startsWith('custom:') && raw.length > 7) return raw as UiFont;
  } catch {
    /* storage can be blocked; the default is fine */
  }
  return 'vazir';
}
const UI_ZOOM: Record<Exclude<UiSize, 'medium'>, string> = { small: '0.92', large: '1.12' };
export type UserStatus = 'online' | 'idle' | 'dnd' | 'invisible';
export type TransmitSetting = 'voice' | 'ptt';
export type ChannelNotifySetting = 'mentions' | 'all';

interface Settings {
  lang: Lang;
  theme: ThemeSetting;
  status: UserStatus;
  transmit: TransmitSetting;
  setTransmit: (m: TransmitSetting) => void;
  /** Device names; empty string means the system default. */
  audioInput: string;
  audioOutput: string;
  setAudioInput: (name: string) => void;
  setAudioOutput: (name: string) => void;
  /** Join and leave sounds on or off. */
  sounds: boolean;
  /** Nicknames of music bots (they connect like people, so they are listed here). */
  botNames: string[];
  setBotNames: (names: string[]) => void;
  setSounds: (on: boolean) => void;
  /** Voice activation level in dBFS: sound quieter than this is not sent. */
  voiceThreshold: number;
  setVoiceThreshold: (db: number) => void;
  /** Microphone gain in percent: 100 is unchanged, up to 400. */
  micGain: number;
  setMicGain: (percent: number) => void;
  /** Background noise suppression on or off. */
  noiseSuppression: boolean;
  setNoiseSuppression: (on: boolean) => void;
  /** Removes the sound of our speakers from the microphone. */
  echoCancel: boolean;
  setEchoCancel: (on: boolean) => void;
  /** Low-frequency filter on the microphone (removes rumble). */
  micHighPass: boolean;
  setMicHighPass: (on: boolean) => void;
  /** How strongly noise suppression applies, in percent (0 = off, 100 = full). */
  noiseAmount: number;
  setNoiseAmount: (percent: number) => void;
  /** Master speaker volume in percent (100 = normal, up to 200). */
  speakerVolume: number;
  setSpeakerVolume: (percent: number) => void;
  /** Notification sound volume in percent (100 = normal). */
  soundVolume: number;
  setSoundVolume: (percent: number) => void;
  /** Soft limiter on the speakers (on by default). */
  speakerLimiter: boolean;
  setSpeakerLimiter: (on: boolean) => void;
  /** Keyboard shortcuts for mute, deafen and push-to-talk. */
  bindings: Bindings;
  setBindings: (next: Bindings) => void;
  /** Which channel messages show a popup: only the ones that name us, or all of them. */
  channelNotify: ChannelNotifySetting;
  setChannelNotify: (v: ChannelNotifySetting) => void;
  /** Popups when someone joins or leaves the channel we are in. */
  notifyJoin: boolean;
  setNotifyJoin: (on: boolean) => void;
  notifyLeave: boolean;
  setNotifyLeave: (on: boolean) => void;
  /** Save chat messages to a log file on this computer. */
  chatLog: boolean;
  setChatLog: (on: boolean) => void;
  /** Save connection events and errors to a debug log file (no message text). */
  debugLog: boolean;
  setDebugLog: (on: boolean) => void;
  /** Largest size of each log file in MB; the oldest lines are removed when it is reached. */
  logMaxMb: number;
  setLogMaxMb: (mb: number) => void;
  /** Start ava with Windows. */
  autostart: boolean;
  setAutostart: (on: boolean) => void;
  /** Closing the window hides ava in the tray instead of quitting. */
  closeToTray: boolean;
  /** Lock the master password after this many idle minutes; 0 means never. */
  autoLockMin: number;
  setAutoLockMin: (min: number) => void;
  /** Custom background picture (desktop only). null means none. */
  bgUrl: string | null;
  setBgUrl: (url: string | null) => void;
  /** How much the picture is faded, 0 to 90 percent. */
  bgDim: number;
  setBgDim: (v: number) => void;
  /** Blur of the picture, 0 to 20 px. */
  bgBlur: number;
  setBgBlur: (v: number) => void;
  /** One picture for the home screen and inside servers (on), or a separate one for each (off). */
  bgSame: boolean;
  setBgSame: (on: boolean) => void;
  /** The picture shown inside a server when bgSame is off. */
  bgServerUrl: string | null;
  setBgServerUrl: (url: string | null) => void;
  bgServerDim: number;
  setBgServerDim: (v: number) => void;
  bgServerBlur: number;
  setBgServerBlur: (v: number) => void;
  /** Where the user is now: on the home screen, or inside a server. */
  bgScope: 'home' | 'server';
  setBgScope: (scope: 'home' | 'server') => void;
  /** Appearance: icon line weight, interface font, text size and tray icon color. */
  iconStyle: IconStyle;
  setIconStyle: (v: IconStyle) => void;
  uiFont: UiFont;
  setUiFont: (v: UiFont) => void;
  uiSize: UiSize;
  setUiSize: (v: UiSize) => void;
  trayStyle: TrayStyle;
  setTrayStyle: (v: TrayStyle) => void;
  /** Blur of the glass panels in px, 0 to 40. */
  glassBlur: number;
  setGlassBlur: (v: number) => void;
  /** Opacity of the glass panels in percent: 100 is the theme look, less is clearer. */
  glassOpacity: number;
  setGlassOpacity: (v: number) => void;
  /** Address of the screen-share relay (for example ws://your-host:8787). Empty turns it off. */
  shareRelay: string;
  setShareRelay: (v: string) => void;
  setCloseToTray: (on: boolean) => void;
  /** Desktop notifications. This switch controls every popup. */
  desktopNotify: boolean;
  setDesktopNotify: (on: boolean) => void;
  /** Resets every setting in this list to its default. Servers and private chats are kept. */
  resetSettings: () => void;
  setLang: (l: Lang) => void;
  setTheme: (t: ThemeSetting) => void;
  setStatus: (s: UserStatus) => void;
  t: (key: Key) => string;
}

const Ctx = createContext<Settings | null>(null);

function load<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    if (v && (allowed as readonly string[]).includes(v)) return v as T;
  } catch {
    /* storage can be blocked; fall back */
  }
  return fallback;
}

function loadText(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function loadList(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

const VOICE_THRESHOLD_DEFAULT = -45;
const VOICE_THRESHOLD_MIN = -70;
const VOICE_THRESHOLD_MAX = -10;
const MIC_GAIN_DEFAULT = 100;
const MIC_GAIN_MAX_PERCENT = 400;

function loadNumber(key: string, min: number, max: number, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    const v = Number(raw);
    if (raw !== null && Number.isFinite(v) && v >= min && v <= max) return v;
  } catch {
    /* storage blocked */
  }
  return fallback;
}

function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => load('hamseda.lang', ['fa', 'en'], 'fa'));
  const [theme, setThemeState] = useState<ThemeSetting>(() =>
    load('hamseda.theme', ['dark', 'light', 'system', 'amoled', 'ocean', 'persian', 'aurora', 'sakura', 'forest', 'sunset', 'cyber', 'paper', 'lavender', 'mint', 'peach', 'mono', 'ruby', 'volt', 'terminal', 'ember', 'royal', 'glass', 'liquid'], 'dark'),
  );
  const [status, setStatusState] = useState<UserStatus>(() =>
    load('hamseda.status', ['online', 'idle', 'dnd', 'invisible'], 'online'),
  );
  const [transmit, setTransmitState] = useState<TransmitSetting>(() =>
    load('hamseda.transmit', ['voice', 'ptt'], 'voice'),
  );
  const [sounds, setSoundsState] = useState(() => load('hamseda.sounds', ['on', 'off'], 'on') === 'on');
  const [botNames, setBotNamesState] = useState<string[]>(() => loadList('hamseda.botNames'));
  const [audioInput, setAudioInputState] = useState(() => loadText('hamseda.audioInput'));
  const [audioOutput, setAudioOutputState] = useState(() => loadText('hamseda.audioOutput'));
  const [voiceThreshold, setVoiceThresholdState] = useState(() =>
    loadNumber('hamseda.voiceThreshold', VOICE_THRESHOLD_MIN, VOICE_THRESHOLD_MAX, VOICE_THRESHOLD_DEFAULT),
  );
  const [micGain, setMicGainState] = useState(() =>
    loadNumber('hamseda.micGain', 0, MIC_GAIN_MAX_PERCENT, MIC_GAIN_DEFAULT),
  );
  const [noiseSuppression, setNoiseSuppressionState] = useState(
    () => load('hamseda.noiseSuppression', ['on', 'off'], 'off') === 'on',
  );
  const [echoCancel, setEchoCancelState] = useState(
    () => load('hamseda.echoCancel', ['on', 'off'], 'off') === 'on',
  );
  const [micHighPass, setMicHighPassState] = useState(
    () => load('hamseda.micHighPass', ['on', 'off'], 'on') === 'on',
  );
  const [noiseAmount, setNoiseAmountState] = useState(() =>
    loadNumber('hamseda.noiseAmount', 0, 100, 100),
  );
  const [speakerVolume, setSpeakerVolumeState] = useState(() =>
    loadNumber('hamseda.speakerVolume', 0, 200, 100),
  );
  const [soundVolume, setSoundVolumeState] = useState(() =>
    loadNumber('hamseda.soundVolume', 0, 100, 100),
  );
  const [speakerLimiter, setSpeakerLimiterState] = useState(
    () => load('hamseda.speakerLimiter', ['on', 'off'], 'off') === 'on',
  );
  const [bindings, setBindingsState] = useState<Bindings>(() => {
    try {
      return parseBindings(localStorage.getItem('hamseda.keys'));
    } catch {
      return DEFAULT_BINDINGS;
    }
  });
  const [channelNotify, setChannelNotifyState] = useState<ChannelNotifySetting>(() =>
    load('hamseda.channelNotify', ['mentions', 'all'], 'mentions'),
  );
  const [notifyJoin, setNotifyJoinState] = useState(() => load('hamseda.notifyJoin', ['on', 'off'], 'off') === 'on');
  const [notifyLeave, setNotifyLeaveState] = useState(() => load('hamseda.notifyLeave', ['on', 'off'], 'off') === 'on');
  const [chatLog, setChatLogState] = useState(() => load('hamseda.chatLog', ['on', 'off'], 'off') === 'on');
  const [debugLog, setDebugLogState] = useState(() => load('hamseda.debugLog', ['on', 'off'], 'off') === 'on');
  const [logMaxMb, setLogMaxMbState] = useState(() => loadNumber('hamseda.logMaxMb', 1, 500, 20));
  const [autostart, setAutostartState] = useState(() => load('hamseda.autostart', ['on', 'off'], 'off') === 'on');
  const [closeToTray, setCloseToTrayState] = useState(() => load('hamseda.closeToTray', ['on', 'off'], 'off') === 'on');
  const [autoLockMin, setAutoLockMinState] = useState(() => loadNumber('hamseda.autoLockMin', 0, 1440, 15));
  const [bgUrl, setBgUrlState] = useState<string | null>(null);
  const [bgDim, setBgDimState] = useState(() => loadNumber('hamseda.bgDim', 0, 90, 30));
  const [bgBlur, setBgBlurState] = useState(() => loadNumber('hamseda.bgBlur', 0, 20, 6));
  const [bgSame, setBgSameState] = useState(() => load('hamseda.bgSame', ['on', 'off'], 'on') === 'on');
  const [bgServerUrl, setBgServerUrlState] = useState<string | null>(null);
  const [bgServerDim, setBgServerDimState] = useState(() => loadNumber('hamseda.bgServerDim', 0, 90, 30));
  const [bgServerBlur, setBgServerBlurState] = useState(() => loadNumber('hamseda.bgServerBlur', 0, 20, 6));
  const [bgScope, setBgScopeState] = useState<'home' | 'server'>('home');
  const [iconStyle, setIconStyleState] = useState<IconStyle>(() =>
    load('hamseda.iconStyle', ['thin', 'normal', 'bold'], 'normal'));
  const [uiFont, setUiFontState] = useState<UiFont>(() => readFont());
  const [uiSize, setUiSizeState] = useState<UiSize>(() =>
    load('hamseda.uiSize', ['small', 'medium', 'large'], 'medium'));
  const [trayStyle, setTrayStyleState] = useState<TrayStyle>(() =>
    load('hamseda.trayStyle', ['blue', 'gold', 'green', 'pink'], 'blue'));
  const [glassBlur, setGlassBlurState] = useState(() => loadNumber('hamseda.glassBlur', 0, 40, 16));
  const [glassOpacity, setGlassOpacityState] = useState(() => loadNumber('hamseda.glassOpacity', 20, 160, 100));
  const [shareRelay, setShareRelayState] = useState(() => loadText('hamseda.shareRelay') || DEFAULT_SIGNAL_URL);
  useEffect(() => {
    void loadBackground('home').then(setBgUrlState);
    void loadBackground('server').then(setBgServerUrlState);
  }, []);
  // Inside a server the server picture is used only when the two are separate; otherwise the home picture stays.
  const inServer = bgScope === 'server' && !bgSame;
  const shownUrl = inServer ? bgServerUrl : bgUrl;
  const shownDim = inServer ? bgServerDim : bgDim;
  const shownBlur = inServer ? bgServerBlur : bgBlur;
  useEffect(() => {
    const el = document.documentElement;
    if (shownUrl) {
      el.classList.add('has-bg');
      el.style.setProperty('--bg-image', `url("${shownUrl}")`);
      el.style.setProperty('--bg-dim', `${shownDim}%`);
      el.style.setProperty('--bg-blur', `${shownBlur}px`);
    } else {
      el.classList.remove('has-bg');
      el.style.removeProperty('--bg-image');
    }
  }, [shownUrl, shownDim, shownBlur]);

  useEffect(() => {
    document.documentElement.style.setProperty('--icon-stroke', ICON_STROKE[iconStyle]);
  }, [iconStyle]);

  useEffect(() => {
    const el = document.documentElement;
    el.style.setProperty('--font', fontStack(uiFont));
  }, [uiFont]);

  // Custom fonts are loaded once, when the desktop app starts, so a saved one works at once.
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return;
    void loadCustomFonts().catch(() => {
      /* a font that cannot be read is skipped; the rest still load */
    });
  }, []);

  useEffect(() => {
    const el = document.documentElement;
    if (uiSize === 'medium') el.style.removeProperty('zoom');
    else el.style.setProperty('zoom', UI_ZOOM[uiSize]);
  }, [uiSize]);

  // The glass panels read these two values: blur in px and the tint strength as a factor.
  useEffect(() => {
    const el = document.documentElement;
    el.style.setProperty('--glass-blur', `${glassBlur}px`);
    el.style.setProperty('--glass-alpha', String(glassOpacity / 100));
  }, [glassBlur, glassOpacity]);

  // The tray icon only exists in the desktop app; the browser demo skips this call.
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return;
    void invoke('tray_set_style', { name: trayStyle }).catch(() => {
      /* a missing tray is not an error for the settings */
    });
  }, [trayStyle]);
  const [desktopNotify, setDesktopNotifyState] = useState(
    () => load('hamseda.desktopNotify', ['on', 'off'], 'off') === 'on',
  );
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia('(prefers-color-scheme: dark)').matches,
  );

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const on = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);

  // Language decides text direction: Persian is right-to-left.
  useEffect(() => {
    const el = document.documentElement;
    el.lang = lang;
    el.dir = lang === 'fa' ? 'rtl' : 'ltr';
    document.title = lang === 'fa' ? 'اوا | ava' : 'ava';
  }, [lang]);

  useEffect(() => {
    const resolved = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;
    document.documentElement.dataset.theme = resolved;
  }, [theme, systemDark]);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    save('hamseda.lang', l);
  }, []);
  const setTheme = useCallback((t: ThemeSetting) => {
    setThemeState(t);
    save('hamseda.theme', t);
  }, []);
  const setStatus = useCallback((s: UserStatus) => {
    setStatusState(s);
    save('hamseda.status', s);
  }, []);
  const setTransmit = useCallback((m: TransmitSetting) => {
    setTransmitState(m);
    save('hamseda.transmit', m);
  }, []);
  const setSounds = useCallback((on: boolean) => {
    setSoundsState(on);
    setSoundsEnabled(on);
    save('hamseda.sounds', on ? 'on' : 'off');
  }, []);
  useEffect(() => setSoundsEnabled(sounds), [sounds]);
  useEffect(() => setSoundsVolume(soundVolume / 100), [soundVolume]);
  const setBotNames = useCallback((names: string[]) => {
    setBotNamesState(names);
    save('hamseda.botNames', JSON.stringify(names));
  }, []);
  const setAudioInput = useCallback((name: string) => {
    setAudioInputState(name);
    save('hamseda.audioInput', name);
  }, []);
  const setAudioOutput = useCallback((name: string) => {
    setAudioOutputState(name);
    save('hamseda.audioOutput', name);
  }, []);

  const setVoiceThreshold = useCallback((db: number) => {
    const v = Math.min(VOICE_THRESHOLD_MAX, Math.max(VOICE_THRESHOLD_MIN, Math.round(db)));
    setVoiceThresholdState(v);
    save('hamseda.voiceThreshold', String(v));
  }, []);
  const setMicGain = useCallback((percent: number) => {
    const v = Math.min(MIC_GAIN_MAX_PERCENT, Math.max(0, Math.round(percent)));
    setMicGainState(v);
    save('hamseda.micGain', String(v));
  }, []);
  const setNoiseSuppression = useCallback((on: boolean) => {
    setNoiseSuppressionState(on);
    save('hamseda.noiseSuppression', on ? 'on' : 'off');
  }, []);
  const setEchoCancel = useCallback((on: boolean) => {
    setEchoCancelState(on);
    save('hamseda.echoCancel', on ? 'on' : 'off');
  }, []);
  const setMicHighPass = useCallback((on: boolean) => {
    setMicHighPassState(on);
    save('hamseda.micHighPass', on ? 'on' : 'off');
  }, []);
  const setNoiseAmount = useCallback((percent: number) => {
    const v = Math.min(100, Math.max(0, Math.round(percent)));
    setNoiseAmountState(v);
    save('hamseda.noiseAmount', String(v));
  }, []);
  const setSoundVolume = useCallback((percent: number) => {
    const v = Math.min(100, Math.max(0, Math.round(percent)));
    setSoundVolumeState(v);
    save('hamseda.soundVolume', String(v));
  }, []);
  const setSpeakerLimiter = useCallback((on: boolean) => {
    setSpeakerLimiterState(on);
    save('hamseda.speakerLimiter', on ? 'on' : 'off');
  }, []);
  const setSpeakerVolume = useCallback((percent: number) => {
    const v = Math.min(200, Math.max(0, Math.round(percent)));
    setSpeakerVolumeState(v);
    save('hamseda.speakerVolume', String(v));
  }, []);
  const setBindings = useCallback((next: Bindings) => {
    setBindingsState(next);
    save('hamseda.keys', JSON.stringify(next));
  }, []);
  const setChannelNotify = useCallback((v: ChannelNotifySetting) => {
    setChannelNotifyState(v);
    save('hamseda.channelNotify', v);
  }, []);
  const setNotifyJoin = useCallback((on: boolean) => {
    setNotifyJoinState(on);
    save('hamseda.notifyJoin', on ? 'on' : 'off');
  }, []);
  const setNotifyLeave = useCallback((on: boolean) => {
    setNotifyLeaveState(on);
    save('hamseda.notifyLeave', on ? 'on' : 'off');
  }, []);
  const setChatLog = useCallback((on: boolean) => {
    setChatLogState(on);
    save('hamseda.chatLog', on ? 'on' : 'off');
  }, []);
  const setDebugLog = useCallback((on: boolean) => {
    setDebugLogState(on);
    save('hamseda.debugLog', on ? 'on' : 'off');
  }, []);
  const setLogMaxMb = useCallback((mb: number) => {
    const v = Math.min(500, Math.max(1, Math.round(mb)));
    setLogMaxMbState(v);
    save('hamseda.logMaxMb', String(v));
  }, []);
  const setAutostart = useCallback((on: boolean) => {
    setAutostartState(on);
    save('hamseda.autostart', on ? 'on' : 'off');
  }, []);
  const setBgUrl = useCallback((url: string | null) => setBgUrlState(url), []);
  const setBgDim = useCallback((v: number) => {
    const n = Math.min(90, Math.max(0, Math.round(v)));
    setBgDimState(n);
    save('hamseda.bgDim', String(n));
  }, []);
  const setBgBlur = useCallback((v: number) => {
    const n = Math.min(20, Math.max(0, Math.round(v)));
    setBgBlurState(n);
    save('hamseda.bgBlur', String(n));
  }, []);
  const setBgServerUrl = useCallback((url: string | null) => setBgServerUrlState(url), []);
  const setBgServerDim = useCallback((v: number) => {
    const n = Math.min(90, Math.max(0, Math.round(v)));
    setBgServerDimState(n);
    save('hamseda.bgServerDim', String(n));
  }, []);
  const setBgServerBlur = useCallback((v: number) => {
    const n = Math.min(20, Math.max(0, Math.round(v)));
    setBgServerBlurState(n);
    save('hamseda.bgServerBlur', String(n));
  }, []);
  const setBgSame = useCallback((on: boolean) => {
    setBgSameState(on);
    save('hamseda.bgSame', on ? 'on' : 'off');
  }, []);
  const setBgScope = useCallback((scope: 'home' | 'server') => setBgScopeState(scope), []);
  const setIconStyle = useCallback((v: IconStyle) => {
    setIconStyleState(v);
    save('hamseda.iconStyle', v);
  }, []);
  const setUiFont = useCallback((v: UiFont) => {
    setUiFontState(v);
    save('hamseda.uiFont', v);
  }, []);
  const setUiSize = useCallback((v: UiSize) => {
    setUiSizeState(v);
    save('hamseda.uiSize', v);
  }, []);
  const setTrayStyle = useCallback((v: TrayStyle) => {
    setTrayStyleState(v);
    save('hamseda.trayStyle', v);
  }, []);
  const setGlassBlur = useCallback((v: number) => {
    const n = Math.min(40, Math.max(0, Math.round(v)));
    setGlassBlurState(n);
    save('hamseda.glassBlur', String(n));
  }, []);
  const setGlassOpacity = useCallback((v: number) => {
    const n = Math.min(160, Math.max(20, Math.round(v)));
    setGlassOpacityState(n);
    save('hamseda.glassOpacity', String(n));
  }, []);
  const setShareRelay = useCallback((v: string) => {
    const url = v.trim().replace(/\/+$/, '');
    setShareRelayState(url);
    save('hamseda.shareRelay', url);
  }, []);
  const setAutoLockMin = useCallback((min: number) => {
    const v = Math.min(1440, Math.max(0, Math.round(min)));
    setAutoLockMinState(v);
    save('hamseda.autoLockMin', String(v));
  }, []);
  const setCloseToTray = useCallback((on: boolean) => {
    setCloseToTrayState(on);
    save('hamseda.closeToTray', on ? 'on' : 'off');
  }, []);
  const setDesktopNotify = useCallback((on: boolean) => {
    setDesktopNotifyState(on);
    save('hamseda.desktopNotify', on ? 'on' : 'off');
  }, []);

  // Only settings keys are removed. Bookmarks, private chats and the profile stay.
  const resetSettings = useCallback(() => {
    const keys = [
      'hamseda.lang', 'hamseda.theme', 'hamseda.status', 'hamseda.transmit', 'hamseda.sounds',
      'hamseda.botNames', 'hamseda.audioInput', 'hamseda.audioOutput', 'hamseda.desktopNotify',
      'hamseda.voiceThreshold', 'hamseda.micGain', 'hamseda.noiseSuppression', 'hamseda.echoCancel', 'hamseda.keys',
      'hamseda.micHighPass', 'hamseda.noiseAmount', 'hamseda.speakerVolume',
      'hamseda.soundVolume', 'hamseda.speakerLimiter',
      'hamseda.channelNotify', 'hamseda.notifyJoin', 'hamseda.notifyLeave', 'hamseda.chatLog',
      'hamseda.debugLog', 'hamseda.logMaxMb', 'hamseda.autostart', 'hamseda.closeToTray',
      'hamseda.autoLockMin', 'hamseda.bgDim', 'hamseda.bgBlur',
      'hamseda.bgSame', 'hamseda.bgServerDim', 'hamseda.bgServerBlur',
      'hamseda.iconStyle', 'hamseda.uiFont', 'hamseda.uiSize', 'hamseda.trayStyle',
      'hamseda.glassBlur', 'hamseda.glassOpacity', 'hamseda.shareRelay',
    ];
    try {
      keys.forEach((k) => localStorage.removeItem(k));
    } catch {
      /* storage blocked: nothing to remove */
    }
    // Reloading applies the defaults everywhere at once (language, theme, devices, sounds).
    window.location.reload();
  }, []);

  const value = useMemo<Settings>(
    () => ({
      lang,
      theme,
      status,
      transmit,
      setTransmit,
      audioInput,
      audioOutput,
      setAudioInput,
      setAudioOutput,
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
      bindings,
      setBindings,
      channelNotify,
      setChannelNotify,
      notifyJoin,
      setNotifyJoin,
      notifyLeave,
      setNotifyLeave,
      chatLog,
      setChatLog,
      debugLog,
      setDebugLog,
      logMaxMb,
      setLogMaxMb,
      autostart,
      setAutostart,
      closeToTray,
      setCloseToTray,
      autoLockMin,
      setAutoLockMin,
      bgUrl,
      setBgUrl,
      bgDim,
      iconStyle,
      setIconStyle,
      uiFont,
      setUiFont,
      uiSize,
      setUiSize,
      trayStyle,
      setTrayStyle,
      glassBlur,
      setGlassBlur,
      glassOpacity,
      setGlassOpacity,
      shareRelay,
      setShareRelay,
      setBgDim,
      bgBlur,
      setBgBlur,
      bgSame,
      setBgSame,
      bgServerUrl,
      setBgServerUrl,
      bgServerDim,
      setBgServerDim,
      bgServerBlur,
      setBgServerBlur,
      bgScope,
      setBgScope,
      sounds,
      setSounds,
      botNames,
      setBotNames,
      setLang,
      setTheme,
      setStatus,
      t: (key) => dictionaries[lang][key],
    }),
    [lang, theme, status, transmit, setTransmit, audioInput, audioOutput, setAudioInput, setAudioOutput, sounds, setSounds, botNames, setBotNames, setLang, setTheme, setStatus, desktopNotify, setDesktopNotify, resetSettings, voiceThreshold, setVoiceThreshold, micGain, setMicGain, noiseSuppression, setNoiseSuppression, echoCancel, setEchoCancel, micHighPass, setMicHighPass, noiseAmount, setNoiseAmount, speakerVolume, setSpeakerVolume, soundVolume, setSoundVolume, speakerLimiter, setSpeakerLimiter, bindings, setBindings, channelNotify, setChannelNotify, notifyJoin, setNotifyJoin, notifyLeave, setNotifyLeave, chatLog, setChatLog, debugLog, setDebugLog, logMaxMb, setLogMaxMb, autostart, setAutostart, closeToTray, setCloseToTray, autoLockMin, setAutoLockMin, bgUrl, bgDim, bgBlur, setBgUrl, setBgDim, setBgBlur, bgSame, setBgSame, bgServerUrl, setBgServerUrl, bgServerDim, setBgServerDim, bgServerBlur, setBgServerBlur, bgScope, setBgScope, iconStyle, setIconStyle, uiFont, setUiFont, uiSize, setUiSize, trayStyle, setTrayStyle, glassBlur, setGlassBlur, glassOpacity, setGlassOpacity, shareRelay, setShareRelay],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSettings(): Settings {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSettings must be used inside <SettingsProvider>');
  return v;
}
