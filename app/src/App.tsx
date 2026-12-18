import './styles/screenshare.css';
import { shareRoomKey } from './lib/shareRoom';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { emit, listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { ArrowRight, Hash, PlugZap, Users } from 'lucide-react';
import { IS_DESKTOP, useBridge } from './bridge';
import { useSettings } from './settings';
import type { BridgeEvent, ServerConfig } from './types';
import { setAutostart, setCloseToTray } from './lib/desktop';
import { ServerRail } from './components/ServerRail';
const ScreenShareView = lazy(() => import('./components/ScreenShareView').then(m => ({ default: m.ScreenShareView })));
import { isShareConfigured } from './lib/screenshare-store';
import type { DmItem } from './components/ServerRail';
import { ServerHome } from './components/ServerHome';
import { ChannelPane } from './components/ChannelPane';
import { ChatArea } from './components/ChatArea';
import { PrivateChats } from './components/PrivateChats';
import type { ServerState } from './types';

/** Name shown for a private conversation: the live nickname, else the last sender's name. */
function personName(server: ServerState, id: number): string {
  const live = server.snapshot?.clients.find((c) => c.id === id);
  const last = server.privateMessages?.[id]?.at(-1);
  return live?.nickname ?? last?.from.nickname ?? '';
}

/**
 * Key for "this person, on this server", used for the unread marks. Client ids change on every
 * connection, so the person's stable identity is used when it is known; the id is only a fallback.
 */
function seenKey(server: ServerState, clientId: number): string {
  const stable =
    server.pmKeys?.[clientId] ?? server.snapshot?.clients.find((c) => c.id === clientId)?.avatarKey;
  return `${server.config.id}:${stable ?? clientId}`;
}
import { MemberList } from './components/MemberList';
import { Ts6ShareButton, Ts6ShareStage } from './components/Ts6ShareStage';
import { RelayShareButton } from './components/RelayShareButton';
import { useTs6Share } from './lib/ts6share';
import { UserPanel } from './components/UserPanel';
import { ConnectDialog } from './components/ConnectDialog';
import { VaultLock } from './components/VaultLock';
import { useVault } from './lib/vault';
const SettingsDialog = lazy(() => import('./components/SettingsDialog').then(m => ({ default: m.SettingsDialog })));
import { useVoiceSounds } from './useVoiceSounds';
import { playMention, playMute, playUnmute, playPttOn, playPttOff, playPrivate, playConnected, playLost, playMicError } from './sounds';
import { QuickSwitch } from './components/QuickSwitch';
import { ServerWelcome } from './components/ServerWelcome';
import { Splash } from './components/Splash';
import { mentions } from './components/ChatArea';
import { AvatarPicturesProvider } from './components/ClientAvatar';
import { loadDisplayName, loadProfile, saveDisplayName } from './lib/profile';
import { characterFor } from './lib/characters';
import { matchesBinding } from './lib/keys';
import { canPopup, popup as popupMsg } from './lib/notify';
import { setLogErrorHandler, writeLog } from './lib/logs';
import { OVERLAY_EVENT, OVERLAY_READY, buildOverlayState, loadOverlaySettings, onOverlaySettingsChange } from './lib/overlay';
import type { OverlayState } from './lib/overlay';
import { getVersion } from '@tauri-apps/api/app';

import type { ChatMessage } from './types';

type Dialog = { kind: 'connect'; editing?: ServerConfig } | { kind: 'settings' } | null;

/** Whether the welcome card was already shown for this server. Storage blocked: it may show again. */
function welcomed(id: string): boolean {
  try {
    return localStorage.getItem(`hamseda.welcomed.${id}`) === '1';
  } catch {
    return false;
  }
}

function markWelcomed(id: string) {
  try {
    localStorage.setItem(`hamseda.welcomed.${id}`, '1');
  } catch {
    /* storage blocked: the card may show again next time */
  }
}

export function App() {
  const { setBgScope, t, transmit, audioInput, audioOutput, desktopNotify, voiceThreshold, micGain, noiseSuppression, echoCancel, micHighPass, noiseAmount, speakerVolume, speakerLimiter, bindings, channelNotify, notifyJoin, notifyLeave, chatLog, debugLog, logMaxMb, autostart, closeToTray, autoLockMin, shareRelay } = useSettings();
  const vault = useVault(autoLockMin);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const showToast = useCallback((message: string) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  }, []);

  // Log files: only the lines the user turned on are written. Message text goes to the chat log only.
  const logRef = useRef({ chatLog, debugLog, logMaxMb });
  logRef.current = { chatLog, debugLog, logMaxMb };
  // Start with Windows and close-to-tray: applied on start and whenever the user changes them.
  useEffect(() => setAutostart(autostart), [autostart]);
  useEffect(() => setCloseToTray(closeToTray), [closeToTray]);
  // Log problems must not be silent: a failed write is shown once, and every start writes a line to debug.log.
  useEffect(() => {
    if (!IS_DESKTOP) return;
    setLogErrorHandler((message) => showToast(`${t('logWriteFailed')} ${message}`));
    getVersion()
      .then((v) => writeLog('debug', `${new Date().toISOString()} start version ${v}`, logRef.current.logMaxMb))
      .catch(() => {});
    return () => setLogErrorHandler(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onBridgeEvent = (ev: BridgeEvent) => {
    const o = logRef.current;
    const at = new Date().toISOString();
    if (ev.type === 'message' && o.chatLog) {
      const where = ev.pmWith !== undefined ? 'private' : ev.channelId ? `channel ${ev.channelId}` : 'server';
      writeLog('chat', `${at} ${ev.connId} ${where} ${ev.message.from.nickname}: ${ev.message.text}`, o.logMaxMb);
    }
    if (o.debugLog && (ev.type === 'status' || ev.type === 'notice')) {
      const detail = ev.type === 'status' ? `${ev.state} ${ev.message ?? ''}` : ev.message;
      writeLog('debug', `${at} ${ev.type} ${ev.connId} ${detail}`, o.logMaxMb);
    }
  };
  const onNotice = useCallback(
    (message: string, code?: string) => {
      // Only a microphone that actually stopped gets a sound; small device glitches stay silent.
      if (code === 'audio_stopped') playMicError();
      const prefix =
        code === 'file_sent' ? t('fileSent') : code === 'file_saved' ? t('fileSaved') : code === 'file_failed' ? t('fileFailed') : null;
      showToast(prefix ? `${prefix} ${message}` : message);
    },
    [showToast],
  );
  const { servers, bridgeUp, connect, disconnect, upsert, remove, send, notePrivate, noteChannel, removePrivate, clearAllPrivate } = useBridge(onNotice, onBridgeEvent);
  // Game overlay: the window follows the settings, and gets the channel list whenever it changes.
  const [overlayCfg, setOverlayCfg] = useState(loadOverlaySettings);
  useEffect(() => onOverlaySettingsChange(() => setOverlayCfg(loadOverlaySettings())), []);
  useEffect(() => {
    if (!IS_DESKTOP) return;
    invoke('overlay_set_hotkey', { combo: overlayCfg.enabled ? overlayCfg.combo : null }).catch(() =>
      showToast(t('overlayKeyUnavailable')),
    );
    invoke('overlay_set_enabled', { on: overlayCfg.enabled }).catch(() => {});
  }, [overlayCfg]);
  useEffect(() => {
    if (!IS_DESKTOP || !overlayCfg.enabled) return;
    const send = () => {
      const list: OverlayState = buildOverlayState(servers) ?? { server: '', channel: '', people: [] };
      void emit(OVERLAY_EVENT, list);
    };
    send();
    let stopped = false;
    let off: (() => void) | undefined;
    // The overlay asks for the list when it starts, so it can catch up.
    listen(OVERLAY_READY, send).then((u) => {
      if (stopped) u();
      else off = u;
    });
    return () => {
      stopped = true;
      off?.();
    };
  }, [servers, overlayCfg.enabled]);
  const lastStatus = useRef<Record<string, string>>({});
  useEffect(() => {
    // Sounds only when the status changes while the app runs, not for the first load.
    for (const [id, s] of Object.entries(servers)) {
      const before = lastStatus.current[id];
      if (before !== undefined && before !== s.status) {
        if (s.status === 'connected') playConnected();
        else if (s.status === 'error' && before === 'connected') playLost();
      }
      lastStatus.current[id] = s.status;
    }
  }, [servers]);
  // Welcome cards waiting to be shown: one per server, the first time we connect to it.
  const [welcomeQueue, setWelcomeQueue] = useState<{ id: string; name: string }[]>([]);
  const lastWelcomeStatus = useRef<Record<string, string>>({});
  useEffect(() => {
    for (const [id, s] of Object.entries(servers)) {
      const before = lastWelcomeStatus.current[id];
      if (s.status === 'connected' && before !== undefined && before !== 'connected' && !welcomed(id)) {
        markWelcomed(id);
        setWelcomeQueue((q) => [...q, { id, name: s.config.name }]);
      }
      lastWelcomeStatus.current[id] = s.status;
    }
  }, [servers]);
  useVoiceSounds(servers, {
    // Popups for people coming into or leaving our channel, when the user asked for them.
    onJoin: (name) => { if (notifyJoin && canPopup()) popupMsg(name, t('popupJoinBody'), 'hamseda-join'); },
    onLeave: (name) => { if (notifyLeave && canPopup()) popupMsg(name, t('popupLeaveBody'), 'hamseda-leave'); },
  });
  // The private conversation on screen (a client id), or null for the channel.
  const [pmWith, setPmWith] = useState<number | null>(null);
  const [pmPage, setPmPage] = useState(false);
  // Last time each private chat was read, keyed "server:person" (the person's stable identity).
  // Stored per browser.
  const [pmSeen, setPmSeen] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem('hamseda.pmSeen') ?? '{}');
    } catch {
      return {};
    }
  });
  const markSeen = useCallback((key: string, ts: number) => {
    setPmSeen((prev) => {
      if ((prev[key] ?? 0) >= ts) return prev;
      const next = { ...prev, [key]: ts };
      try {
        localStorage.setItem('hamseda.pmSeen', JSON.stringify(next));
      } catch {
        /* storage blocked: unread marks reset on restart */
      }
      return next;
    });
  }, []);
  const [quickOpen, setQuickOpen] = useState(false);
  const [channelsOpen, setChannelsOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const seenRef = useRef<Set<string>>(new Set());
  const primedRef = useRef(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selectedChannel, setSelectedChannel] = useState<Record<string, number>>({});
  const [dialog, setDialog] = useState<Dialog>(null);
  const [showSplash, setShowSplash] = useState(true);

  const list = useMemo(() => Object.values(servers), [servers]);
  const active = activeId ? servers[activeId] : undefined;
  // The background picture depends on the screen: the home screen, or inside a server.
  useEffect(() => setBgScope(active ? 'server' : 'home'), [active, setBgScope]);
  // Switching servers clears the open private chat, except when the bar opens one.
  const keepPmWith = useRef(false);
  useEffect(() => {
    if (keepPmWith.current) {
      keepPmWith.current = false;
      return;
    }
    setPmWith(null);
  }, [activeId]);
  const snap = active?.snapshot;
  const self = snap?.clients.find((c) => c.isSelf);

  // If the active server was removed, go back home.
  useEffect(() => {
    if (activeId && !servers[activeId]) setActiveId(null);
  }, [activeId, servers]);

  // Which channel the chat shows: the one you clicked, else the one you are in, else the first room.
  const channelId = useMemo(() => {
    if (!active || !snap) return null;
    const picked = selectedChannel[active.config.id];
    if (picked && snap.channels.some((c) => c.id === picked)) return picked;
    if (self && snap.channels.some((c) => c.id === self.channelId)) return self.channelId;
    return snap.channels.find((c) => !c.isSpacer)?.id ?? null;
  }, [active, snap, selectedChannel, self]);
  const channel = snap?.channels.find((c) => c.id === channelId) ?? null;

  // Demo and real desktop connections accept actions; the browser's ServerQuery view is read-only.
  const readOnly = !IS_DESKTOP && active?.config.mode === 'serverquery';
  const canInteract = active?.status === 'connected' && !readOnly;
  // One share per channel: the room is the server id plus the channel id.
  const roomKey =
    active && channelId && pmWith === null && active.config.address
      ? shareRoomKey(active.config.address, active.config.port, channelId)
      : null;

  // TS6 screen sharing uses the server you are already connected to: no extra infrastructure is
  // needed, but only 6.x servers carry the stream commands.
  // The button shows on every TeamSpeak connection of the desktop app. On an older server it is
  // disabled and sends nothing, so servers and clients without screen share never see it.
  const shareHere = IS_DESKTOP && active?.config.mode === 'teamspeak' && active.status === 'connected';
  const serverVersion = snap?.server.version ?? '';
  // An empty version means the server did not say; treat it as a possible TS6 server.
  const ts6Enabled = shareHere && (serverVersion === '' || /\b6\./.test(serverVersion));
  // Older servers have no screen share of their own. Then a relay from Settings carries the
  // setup messages between ava users; the TeamSpeak server and its clients see nothing.
  const relayEnabled = shareHere && !ts6Enabled && isShareConfigured(shareRelay);
  const ts6 = useTs6Share({
    server: active ?? null,
    selfId: snap?.selfId ?? 0,
    enabled: ts6Enabled,
    onRequest: (command, args) => {
      if (active) send({ type: 'streamRequest', connId: active.config.id, command, arguments: args });
    },
  });

  const toggleMic = useCallback(() => {
    if (!active || !self) return;
    if (self.inputMuted) playUnmute();
    else playMute();
    send({ type: 'setSelfState', connId: active.config.id, inputMuted: !self.inputMuted });
  }, [active, self, send]);

  const toggleDeaf = useCallback(() => {
    if (!active || !self) return;
    // Deafen also mutes the microphone, like Discord and TeamSpeak.
    const next = !self.outputMuted;
    send({
      type: 'setSelfState',
      connId: active.config.id,
      outputMuted: next,
      ...(next ? { inputMuted: true } : {}),
    });
  }, [active, self, send]);

  // Keyboard shortcuts for mute and deafen. The keys come from the settings (default Ctrl+Shift+M and Ctrl+Shift+D).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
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
  }, [toggleMic, toggleDeaf, bindings.mute, bindings.deafen]);

  // Ctrl+K: jump to a room or a person.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuickOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // New mentions, private messages and channel messages: a sound, and desktop popups when the window is not focused.
  // The first pass only marks what is already there, so connecting does not ring for old messages.
  useEffect(() => {
    const fresh: { title: string; body: string; kind: 'pm' | 'mention' | 'channel' }[] = [];
    for (const s of Object.values(servers)) {
      const selfId = s.snapshot?.selfId ?? -1;
      const me = s.snapshot?.clients.find((c) => c.isSelf)?.nickname ?? s.config.nickname;
      const scan = (list: ChatMessage[] | undefined, pm: boolean) => {
        for (const m of list ?? []) {
          const key = `${s.config.id}|${pm ? 'p' : 'c'}|${m.id}`;
          if (seenRef.current.has(key)) continue;
          seenRef.current.add(key);
          if (!primedRef.current || m.from.id === selfId) continue;
          const kind = pm ? 'pm' : mentions(m.text, me) ? 'mention' : 'channel';
          if (kind !== 'channel' || channelNotify === 'all') {
            fresh.push({ title: m.from.nickname, body: m.text, kind });
          }
        }
      };
      for (const list of Object.values(s.messages)) scan(list, false);
      for (const list of Object.values(s.privateMessages ?? {})) scan(list, true);
    }
    if (primedRef.current && fresh.some((n) => n.kind === 'pm')) playPrivate();
    if (primedRef.current && fresh.some((n) => n.kind === 'mention')) playMention();
    // Private messages have their own popup below; this covers mentions and, when chosen, all channel messages.
    const popups = fresh.filter((n) => n.kind !== 'pm');
    if (primedRef.current && desktopNotify && popups.length > 0) {
      if ('Notification' in window && Notification.permission === 'default') {
        void Notification.requestPermission();
      } else if (canPopup()) {
        for (const n of popups.slice(0, 3)) popupMsg(n.title, n.body, 'hamseda-msg');
      }
    }
    primedRef.current = true;
  }, [servers, channelNotify, desktopNotify, t]);

  // The last desktop server the user opened. Voice and push-to-talk keep working on it
  // after the user goes to Home or Settings, so it must not depend on the open view.
  const [voiceConnId, setVoiceConnId] = useState<string | null>(null);
  useEffect(() => {
    if (IS_DESKTOP && active?.status === 'connected' && active.config.mode !== 'demo') setVoiceConnId(active.config.id);
  }, [active]);

  // Desktop connections only: the core handles the microphone and the input mode.
  const voiceConn = voiceConnId ? servers[voiceConnId] : undefined;
  const liveDesktopId =
    IS_DESKTOP && voiceConn?.status === 'connected' && voiceConn.config.mode !== 'demo'
      ? voiceConn.config.id
      : null;

  // Send the input mode to the live connection, on connect and whenever the setting changes.
  useEffect(() => {
    if (!liveDesktopId) return;
    send({
      type: 'setTransmit',
      connId: liveDesktopId,
      mode: transmit === 'ptt' ? { kind: 'ptt' } : { kind: 'voice', thresholdDb: voiceThreshold },
    });
  }, [liveDesktopId, transmit, voiceThreshold, send]);

  // Microphone gain (percent to multiplier) and noise suppression, sent on connect and on change.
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

  // Microphone and speaker choice, sent on connect and whenever it changes.
  useEffect(() => {
    if (!liveDesktopId) return;
    send({
      type: 'setAudioDevices',
      connId: liveDesktopId,
      input: audioInput || null,
      output: audioOutput || null,
    });
  }, [liveDesktopId, audioInput, audioOutput, send]);

  // The push-to-talk key is registered for the whole system, but only in push-to-talk mode.
  // Letter and space keys are taken from every program while they are registered, so the user is warned.
  useEffect(() => {
    if (!IS_DESKTOP) return;
    const code = transmit === 'ptt' ? bindings.ptt.code : null;
    invoke('ptt_set_key', { code }).catch(() => showToast(t('pttKeyUnavailable')));
    if (code && /^(Key[A-Z]|Space|Digit[0-9])$/.test(code)) showToast(t('pttKeyGlobalWarning'));
  }, [transmit, bindings.ptt.code, showToast, t]);

  // Push-to-talk: hold V to send voice while the input mode is push-to-talk.
  useEffect(() => {
    if (!liveDesktopId || transmit !== 'ptt') return;
    let held = false;
    const setDown = (down: boolean) => {
      if (down !== held) {
        held = down;
        if (down) playPttOn();
        else playPttOff();
      }
      send({ type: 'ptt', connId: liveDesktopId, down });
    };
    const onDown = (e: KeyboardEvent) => {
      if (e.repeat || !matchesBinding(e, bindings.ptt)) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      setDown(true);
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.code === bindings.ptt.code) setDown(false);
    };
    const onBlur = () => setDown(false);
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    // The global key also works while another program has the focus.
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
  }, [liveDesktopId, transmit, send, bindings.ptt]);

  // Every server connects with the one name from the profile page.
  const connectNamed = (config: ServerConfig) => connect({ ...config, nickname: loadDisplayName() ?? config.nickname });

  const submitConfig = (config: ServerConfig) => {
    upsert(config);
    setDialog(null);
    setActiveId(config.id);
    connectNamed(config);
  };

  const selfChannelName = snap?.channels.find((c) => c.id === self?.channelId)?.name;

  // Leave the server: disconnect, play the exit animation, then return to the home screen.
  const [leaving, setLeaving] = useState(false);
  const leaveServer = (server: ServerState) => {
    setLeaving(true);
    setTimeout(() => {
      disconnect(server.config.id);
      setActiveId(null);
      setLeaving(false);
    }, 320);
  };

  // Private chats across all servers, newest first, with unread counts.
  const dms: DmItem[] = useMemo(
    () =>
      list
        .flatMap((server) => {
          const selfId = server.snapshot?.selfId ?? -1;
          return Object.entries(server.privateMessages ?? {})
            .filter(([, msgs]) => msgs.length > 0)
            .map(([id, msgs]) => {
              const clientId = Number(id);
              const last = msgs[msgs.length - 1];
              const key = seenKey(server, clientId);
              const seen = pmSeen[key] ?? 0;
              const live = server.snapshot?.clients.find((c) => c.id === clientId);
              return {
                key,
                connId: server.config.id,
                clientId,
                name: live?.nickname ?? last.from.nickname,
                unread: msgs.filter((m) => m.from.id !== selfId && m.ts > seen).length,
                last: last.ts,
              };
            });
        })
        .sort((a, b) => b.last - a.last)
        .map(({ last: _last, ...rest }) => rest),
    [list, pmSeen],
  );

  // Opening a private chat from the bar: switch to its server and show the page.
  const openDm = (connId: string, clientId: number) => {
    if (connId !== activeId) keepPmWith.current = true;
    setActiveId(connId);
    setPmWith(clientId);
    setPmPage(true);
    const server = servers[connId];
    const msgs = server?.privateMessages?.[clientId] ?? [];
    if (server && msgs.length > 0) markSeen(seenKey(server, clientId), msgs[msgs.length - 1].ts);
  };

  // While a private chat is open, anything new in it counts as read.
  useEffect(() => {
    if (!active || !pmPage || pmWith === null) return;
    const msgs = active.privateMessages?.[pmWith] ?? [];
    if (msgs.length > 0) markSeen(seenKey(active, pmWith), msgs[msgs.length - 1].ts);
  }, [active, pmPage, pmWith, markSeen]);

  const pmCount = active
    ? Object.values(active.privateMessages ?? {}).filter((l) => l.length > 0).length
    : 0;

  // Desktop notification when a new private message arrives while the window is in the background.
  const unreadTotal = dms.reduce((sum, d) => sum + d.unread, 0);
  const lastUnread = useRef(unreadTotal);
  useEffect(() => {
    const before = lastUnread.current;
    lastUnread.current = unreadTotal;
    if (unreadTotal <= before || !desktopNotify || !document.hidden) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    try {
      new Notification(t('newPrivateNotice'), { body: t('newPrivateBody'), tag: 'hamseda-pm' });
    } catch {
      /* some systems refuse notifications; the unread badge still shows */
    }
  }, [unreadTotal, desktopNotify, t]);

  // Joining a channel: a password-protected or full channel is not joined; a short notice says why.
  const tryJoin = (channelId: number) => {
    if (!active || !canInteract) return;
    const chan = active.snapshot?.channels.find((c) => c.id === channelId);
    const clients = active.snapshot?.clients ?? [];
    const inside = clients.some((c) => c.id === active.snapshot?.selfId && c.channelId === channelId);
    if (chan && !inside) {
      if (chan.password) {
        showToast(t('joinLocked'));
        return;
      }
      const count = clients.filter((c) => c.channelId === channelId).length;
      if (chan.maxClients && count >= chan.maxClients) {
        showToast(t('joinFull'));
        return;
      }
    }
    send({ type: 'joinChannel', connId: active.config.id, channelId });
  };

  // Pictures of the active server's people. Anyone without one gets a fixed character.
  const avatarMap = useMemo(() => {
    const map: Record<number, string> = {};
    for (const c of active?.snapshot?.clients ?? []) {
      const picture = active?.avatars?.[c.id];
      if (picture) map[c.id] = picture;
      else if (c.avatarKey) map[c.id] = characterFor(c.avatarKey);
    }
    return map;
  }, [active]);

  // Our picture goes to every server we are connected to, now and after each new connection.
  const sendPicture = (connId: string, picture: string) =>
    send({ type: 'setAvatar', connId, data: picture.split(',')[1] ?? '' });
  // Files for a channel: read the file as base64 and hand it to the session, which uploads it.
  const sendFile = (connId: string, file: File) => {
    if (file.size > 20 * 1024 * 1024) {
      showToast(t('fileTooBig'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? '');
      send({ type: 'sendFile', connId, name: file.name, data: url.split(',')[1] ?? '' });
    };
    reader.readAsDataURL(file);
  };
  const connectedKey = list
    .filter((s) => s.status === 'connected')
    .map((s) => s.config.id)
    .join(',');
  useEffect(() => {
    const picture = loadProfile().picture;
    if (!picture || !connectedKey) return;
    for (const connId of connectedKey.split(',')) sendPicture(connId, picture);
  }, [connectedKey]);

  if (showSplash) return <Splash onDone={() => setShowSplash(false)} />;
  if (vault.status.enabled && !vault.status.unlocked) return <VaultLock onDone={vault.refresh} />;

  return (
    <AvatarPicturesProvider value={avatarMap}>
    <div className="app">
      {!bridgeUp && (
        <div className="banner" role="alert">
          <PlugZap size={16} />
          <strong>{t('bridgeDown')}</strong>
          <span>{t('bridgeDownHelp')}</span>
        </div>
      )}

      {welcomeQueue[0] && (
        <ServerWelcome
          key={welcomeQueue[0].id}
          name={welcomeQueue[0].name}
          onDone={() => setWelcomeQueue((q) => q.slice(1))}
        />
      )}

      <div className={`shell${leaving ? ' leaving' : ''}`}>
        {active && (
          <ServerRail
            servers={list}
            activeId={activeId}
            onSelect={(id) => {
              setPmPage(false);
              setActiveId(id);
            }}
            onAdd={() => setDialog({ kind: 'connect' })}
            dms={dms.filter((d) => d.unread > 0)}
            onOpenDm={openDm}
            pmUnread={dms.reduce((sum, d) => sum + d.unread, 0)}
            onOpenPrivate={() => {
              // Open the most recent private chat; with none yet, say so.
              if (dms.length > 0) openDm(dms[0].connId, dms[0].clientId);
              else showToast(t('noPrivate'));
            }}
          />
        )}

        {!active && (
          <ServerHome
            servers={list}
            onOpen={(id) => setActiveId(id)}
            onConnect={(s) => connectNamed(s.config)}
            onAdd={() => setDialog({ kind: 'connect' })}
            nickname={loadDisplayName() ?? list[0]?.config.nickname ?? 'Guest'}
            onSettings={() => setDialog({ kind: 'settings' })}
            onEdit={(config) => setDialog({ kind: 'connect', editing: config })}
            onRemove={(id) => remove(id)}
            pmUnread={dms.reduce((sum, d) => sum + d.unread, 0)}
            onOpenPrivate={() => {
              // Open the most recent private chat; with none yet, say so.
              if (dms.length > 0) openDm(dms[0].connId, dms[0].clientId);
              else showToast(t('noPrivate'));
            }}
            onPictureChange={(picture) => {
              if (!picture) return; // removing it here only; the server keeps the last picture
              list.filter((s) => s.status === 'connected').forEach((s) => sendPicture(s.config.id, picture));
            }}
            onRename={(name) => {
              // The new name is the one name for every server, used the next time we connect.
              saveDisplayName(name);
              list.forEach((srv) => upsert({ ...srv.config, nickname: name }));
              showToast(t('profRenamed'));
            }}
          />
        )}

        {active && pmPage && (
          <main className="pm-page">
            <header className="srv-page-head">
              <button
                type="button"
                className="srv-back"
                onClick={() => {
                  setPmPage(false);
                  setPmWith(null);
                }}
              >
                <ArrowRight size={16} /> {t('profileBack')}
              </button>
              <h1>{t('privateChats')}</h1>
            </header>
            <div className="pm-body">
              <div className="pm-side">
                <PrivateChats
                  server={active}
                  selectedId={pmWith}
                  onOpen={(id) => setPmWith(id)}
                  onDelete={(id) => {
                    removePrivate(active.config.id, id);
                    if (pmWith === id) setPmWith(null);
                  }}
                  unreadOf={(id) => dms.find((d) => d.connId === active.config.id && d.clientId === id)?.unread ?? 0}
                />
                {pmCount === 0 && <p className="pm-empty">{t('noPrivate')}</p>}
              </div>
              {pmWith !== null ? (
                <ChatArea
                  channel={null}
                  selfName={self?.nickname ?? active.config.nickname}
                  privateWith={personName(active, pmWith)}
                  messages={active.privateMessages?.[pmWith] ?? []}
                  selfId={snap?.selfId ?? 0}
                  onDeleteMessage={(msgId) => removePrivate(active.config.id, pmWith, msgId)}
                  canSend={canInteract}
                  onSend={(text) => {
                    send({ type: 'sendPrivate', connId: active.config.id, clientId: pmWith, text });
                    if (IS_DESKTOP) notePrivate(active.config.id, pmWith, text);
                  }}
                />
              ) : (
                <div className="pm-placeholder">{t('pickPrivate')}</div>
              )}
            </div>
          </main>
        )}

        {active && !pmPage && (
          <>
            <div className={`left-col${channelsOpen ? ' open' : ''}`}>
              <ChannelPane
              server={active}
              groups={snap?.groups}
              groupIcons={active.groupIcons ?? {}}
              selectedChannelId={channelId}
              onSelectChannel={(id) => {
                setPmWith(null);
                setChannelsOpen(false);
                setSelectedChannel((s) => ({ ...s, [active.config.id]: id }));
              }}
              onJoinChannel={(id) => {
                setSelectedChannel((s) => ({ ...s, [active.config.id]: id }));
                tryJoin(id);
              }}
              onReconnect={() => connectNamed(active.config)}
              onDisconnect={() => disconnect(active.config.id)}
              onEdit={() => setDialog({ kind: 'connect', editing: active.config })}
              onRemove={() => remove(active.config.id)}
              onPrivate={(clientId) => openDm(active.config.id, clientId)}
              onModerate={(action) => send({ ...action, connId: active.config.id })}
              onChannelAdmin={(action) => send({ ...action, connId: active.config.id })}
              onClientVolume={(clientId, volume, muted) =>
                send({ type: 'setClientVolume', connId: active.config.id, clientId, volume, muted })
              }
              />
              <UserPanel
                nickname={active.config.nickname}
                self={active.status === 'connected' ? self : undefined}
                channelName={active.status === 'connected' ? selfChannelName : undefined}
                onToggleMic={toggleMic}
                onToggleDeaf={toggleDeaf}
                onSettings={() => setDialog({ kind: 'settings' })}
                shareSlot={
                  ts6Enabled ? (
                    <Ts6ShareButton share={ts6} available={shareHere} />
                  ) : relayEnabled ? (
                    <RelayShareButton roomKey={roomKey} signalUrl={shareRelay} />
                  ) : null
                }
                onLeave={
                  active.status === 'connected' || active.status === 'connecting'
                    ? () => leaveServer(active)
                    : undefined
                }
              />
            </div>

            {/* Phone widths: the channel list is a drawer opened from this button. */}
            <button
              type="button"
              className="phone-channels-btn"
              aria-label={t('channels')}
              aria-expanded={channelsOpen}
              onClick={() => setChannelsOpen((o) => !o)}
            >
              <Hash size={20} />
            </button>
            <button
              type="button"
              className="phone-members-btn"
              aria-label={t('members')}
              aria-expanded={membersOpen}
              onClick={() => setMembersOpen((o) => !o)}
            >
              <Users size={20} />
            </button>
            {(channelsOpen || membersOpen) && (
              <div
                className="phone-scrim"
                onClick={() => {
                  setChannelsOpen(false);
                  setMembersOpen(false);
                }}
              />
            )}

            <div className="chat-with-share">
              {!readOnly && relayEnabled && (
                <Suspense fallback={null}>
                  <ScreenShareView roomKey={roomKey} signalUrl={shareRelay} />
                </Suspense>
              )}
              {!readOnly && <Ts6ShareStage share={ts6} />}
              <ChatArea
                channel={pmWith !== null ? null : channel}
                selfName={self?.nickname ?? active.config.nickname}
                privateWith={pmWith !== null ? personName(active, pmWith) : undefined}
                messages={
                  pmWith !== null
                    ? active.privateMessages?.[pmWith] ?? []
                    : channelId
                      ? active.messages[channelId] ?? []
                      : []
                }
                selfId={snap?.selfId ?? 0}
                onSendFile={(file) => sendFile(active.config.id, file)}
                onFetchFile={(name, path) => send({ type: 'fetchFile', connId: active.config.id, name, path })}
                files={active.files ?? []}
                onListFiles={(path) => send({ type: 'listFiles', connId: active.config.id, path })}
                onPlayPad={(data) => send({ type: 'playSound', connId: active.config.id, data })}
                canSend={
                  canInteract &&
                  (pmWith !== null || (!!self && self.channelId === channelId))
                }
                onSend={(text) => {
                  if (pmWith !== null) {
                    send({ type: 'sendPrivate', connId: active.config.id, clientId: pmWith, text });
                    // The desktop core does not echo our private messages; browser demo sessions do.
                    if (IS_DESKTOP) notePrivate(active.config.id, pmWith, text);
                  } else if (channelId) {
                    send({ type: 'sendMessage', connId: active.config.id, channelId, text });
                    // The server does not echo our own channel messages either; show them at once.
                    if (IS_DESKTOP) noteChannel(active.config.id, channelId, text);
                  }
                }}
              />
            </div>

            {quickOpen && snap && (
              <QuickSwitch
                channels={snap.channels}
                clients={snap.clients.filter((c) => !c.isSelf)}
                onChannel={(id) => {
                  setPmWith(null);
                  setSelectedChannel((s) => ({ ...s, [active.config.id]: id }));
                }}
                onUser={(id) => setPmWith(id)}
                onClose={() => setQuickOpen(false)}
              />
            )}
            {snap && <MemberList
                className={membersOpen ? 'open' : undefined}
                clients={snap.clients}
                groups={snap.groups}
                groupIcons={active.groupIcons ?? {}}
                channels={snap.channels}
                privateMessages={active.privateMessages}
                onMessage={(id) => setPmWith(id)}
                onJoinChannel={(id) => tryJoin(id)}
              />}
          </>
        )}
      </div>

      {dialog?.kind === 'connect' && (
        <ConnectDialog
          key={dialog.editing?.id ?? 'new'}
          initial={dialog.editing}
          onSubmit={submitConfig}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'settings' && (
        <Suspense fallback={null}>
          <SettingsDialog onClose={() => setDialog(null)} onClearPrivate={clearAllPrivate} />
        </Suspense>
      )}

      {toast && (
        <div className="toast" role="status" dir="auto">
          {toast}
        </div>
      )}
    </div>
    </AvatarPicturesProvider>
  );
}
