import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { BridgeEvent, ServerConfig, ServerState, ChatMessage, Snapshot } from './types';
import { persistable, reconcilePrivate } from './lib/privateChats';
import { createDemoSession } from '../../bridge/src/demo.mjs';
import type { DemoSession } from '../../bridge/src/demo.mjs';

const BRIDGE_URL = import.meta.env.VITE_BRIDGE_URL ?? 'ws://127.0.0.1:8787';
/** True inside the desktop app (Tauri). In a plain browser the Node bridge is used instead. */
export const IS_DESKTOP = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
/** Static demo build (GitHub Pages): no bridge, the demo servers run inside the page. */
export const STATIC_DEMO = import.meta.env.VITE_STATIC_DEMO === '1';
const DESKTOP_EVENT = 'hamseda://event';
const STORAGE_KEY = 'hamseda.servers';

type Servers = Record<string, ServerState>;

type Action =
  | { type: 'privateSent'; connId: string; peerId: number; text: string }
  | { type: 'channelSent'; connId: string; channelId: number; text: string }
  | { type: 'privateRemove'; connId: string; peerId: number; msgId?: string }
  | { type: 'privateClearAll' }
  | { type: 'upsert'; config: ServerConfig }
  | { type: 'remove'; id: string }
  | { type: 'bridgeDown' }
  | { type: 'event'; event: BridgeEvent };

/** Marks who is sending voice right now on a snapshot's client list. */
function withTalking(snapshot: Snapshot, ids: number[]): Snapshot {
  const talking = new Set(ids);
  return { ...snapshot, clients: snapshot.clients.map((c) => ({ ...c, talking: talking.has(c.id) })) };
}

function reducer(state: Servers, action: Action): Servers {
  switch (action.type) {
    case 'privateSent': {
      // Our own private message: the server does not echo it back, so the UI adds it.
      const s = state[action.connId];
      if (!s) return state;
      const me = s.snapshot?.clients.find((c) => c.isSelf);
      const message = {
        id: `${Date.now()}-${Math.random()}`,
        from: { id: me?.id ?? 0, nickname: me?.nickname ?? '' },
        text: action.text,
        ts: Date.now(),
        fromSelf: true,
      };
      const list = s.privateMessages?.[action.peerId] ?? [];
      return {
        ...state,
        [action.connId]: {
          ...s,
          privateMessages: { ...(s.privateMessages ?? {}), [action.peerId]: [...list, message].slice(-200) },
        },
      };
    }
    case 'channelSent': {
      // Our own channel message: the server does not echo it back, so the UI adds it.
      const s = state[action.connId];
      if (!s) return state;
      const me = s.snapshot?.clients.find((c) => c.isSelf);
      const message = {
        id: `${Date.now()}-${Math.random()}`,
        from: { id: me?.id ?? 0, nickname: me?.nickname ?? '' },
        text: action.text,
        ts: Date.now(),
        fromSelf: true,
      };
      const list = s.messages[action.channelId] ?? [];
      return {
        ...state,
        [action.connId]: {
          ...s,
          messages: { ...s.messages, [action.channelId]: [...list, message].slice(-200) },
        },
      };
    }
    case 'privateRemove': {
      // Local only: the other person's copy is not touched (TeamSpeak has no remote delete for private messages).
      const s = state[action.connId];
      if (!s || !s.privateMessages) return state;
      const pm = { ...s.privateMessages };
      if (action.msgId === undefined) {
        delete pm[action.peerId];
      } else {
        const left = (pm[action.peerId] ?? []).filter((m) => m.id !== action.msgId);
        if (left.length === 0) delete pm[action.peerId];
        else pm[action.peerId] = left;
      }
      return { ...state, [action.connId]: { ...s, privateMessages: pm } };
    }
    case 'privateClearAll': {
      const next: Servers = {};
      for (const [id, s] of Object.entries(state)) next[id] = { ...s, privateMessages: {}, privateArchive: {}, pmKeys: {} };
      return next;
    }
    case 'upsert': {
      const old = state[action.config.id];
      return {
        ...state,
        [action.config.id]: old
          ? { ...old, config: action.config }
          : { config: action.config, status: 'disconnected', messages: {} },
      };
    }
    case 'remove': {
      const next = { ...state };
      delete next[action.id];
      return next;
    }
    case 'bridgeDown': {
      const next: Servers = {};
      for (const [id, s] of Object.entries(state)) {
        const wasLive = s.status === 'connecting' || s.status === 'connected';
        next[id] = wasLive ? { ...s, status: 'disconnected', message: undefined } : s;
      }
      return next;
    }
    case 'event': {
      const ev = action.event;
      const s = state[ev.connId];
      if (!s) return state;
      switch (ev.type) {
        case 'status':
          return {
            ...state,
            [ev.connId]: {
              ...s,
              status: ev.state,
              message: ev.message,
              // a fresh connection starts with a clean slate
              // Client ids change with every connection, so private conversations are filed under the
              // person's stable key and brought back when that person shows up again.
              ...(ev.state === 'connecting'
                ? {
                    snapshot: undefined,
                    messages: {},
                    avatars: {},
                    talkingIds: undefined,
                    privateArchive: persistable(s),
                    privateMessages: {},
                    pmKeys: {},
                  }
                : {}),
            },
          };
        case 'snapshot': {
          const { type: _t, connId: _c, ...snapshot } = ev;
          // Once the app has reported who talks, that report is the truth for the client list.
          return {
            ...state,
            [ev.connId]: {
              ...s,
              ...reconcilePrivate(s, snapshot),
              snapshot: s.talkingIds ? withTalking(snapshot, s.talkingIds) : snapshot,
            },
          };
        }
        case 'talking': {
          return {
            ...state,
            [ev.connId]: {
              ...s,
              talkingIds: ev.clientIds,
              snapshot: s.snapshot ? withTalking(s.snapshot, ev.clientIds) : s.snapshot,
            },
          };
        }
        case 'clientPatch': {
          if (!s.snapshot) return state;
          return {
            ...state,
            [ev.connId]: {
              ...s,
              snapshot: {
                ...s.snapshot,
                clients: s.snapshot.clients.map((c) =>
                  c.id === ev.clientId ? { ...c, ...ev.changes } : c,
                ),
              },
            },
          };
        }
        case 'message': {
          if (ev.pmWith !== undefined) {
            const pm = s.privateMessages?.[ev.pmWith] ?? [];
            return {
              ...state,
              [ev.connId]: {
                ...s,
                privateMessages: { ...(s.privateMessages ?? {}), [ev.pmWith]: [...pm, ev.message].slice(-200) },
              },
            };
          }
          const list = s.messages[ev.channelId] ?? [];
          return {
            ...state,
            [ev.connId]: {
              ...s,
              messages: { ...s.messages, [ev.channelId]: [...list, ev.message].slice(-200) },
            },
          };
        }
        case 'whisperTargets':
          return {
            ...state,
            [ev.connId]: { ...s, whisperTo: ev.clientIds },
          };
        case 'fileList':
          return {
            ...state,
            [ev.connId]: { ...s, files: ev.entries, filesPath: ev.path },
          };
        case 'groupIcon':
          return {
            ...state,
            [ev.connId]: { ...s, groupIcons: { ...(s.groupIcons ?? {}), [ev.iconId]: ev.dataUrl } },
          };
        case 'avatar':
          return {
            ...state,
            [ev.connId]: { ...s, avatars: { ...(s.avatars ?? {}), [ev.clientId]: ev.dataUrl } },
          };
        case 'streamCommand':
          return {
            ...state,
            [ev.connId]: {
              ...s,
              streamCommands: [
                ...(s.streamCommands ?? []),
                {
                  command: ev.command,
                  arguments: ev.arguments,
                  receivedAt: Math.max(Date.now(), (s.streamCommands?.at(-1)?.receivedAt ?? 0) + 1),
                },
              ].slice(-200),
            },
          };
        case 'notice':
          return state; // shown as a toast by the caller
      }
    }
  }
}

/** Bookmarks live in localStorage. Passwords are never stored in browser storage. */
function loadBookmarks(): Servers {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const list = JSON.parse(raw) as ServerConfig[];
    const out: Servers = {};
    for (const config of list) {
      // Scrub any password left over from older versions.
      const clean: ServerConfig = {
        ...config,
        password: undefined,
        rememberPassword: false,
        query: { ...config.query, password: undefined },
      };
      out[clean.id] = { config: clean, status: 'disconnected', messages: {}, privateMessages: {}, privateArchive: loadPrivate(clean.id) };
    }
    return out;
  } catch {
    return {};
  }
}

/** Old versions saved conversations by client id, which changes on every connection. Those cannot be trusted. */
const legacyPmKey = (id: string) => `hamseda.pm.${id}`;
const pmKey = (id: string) => `hamseda.pm.v2.${id}`;

/** Private messages are kept on this computer, the last 200 per person, by the person's stable key. */
function loadPrivate(id: string): Record<string, ChatMessage[]> {
  try {
    localStorage.removeItem(legacyPmKey(id));
    const raw = localStorage.getItem(pmKey(id));
    return raw ? (JSON.parse(raw) as Record<string, ChatMessage[]>) : {};
  } catch {
    return {};
  }
}

function savePrivate(id: string, data: Record<string, ChatMessage[]>) {
  try {
    const trimmed: Record<string, ChatMessage[]> = {};
    for (const [key, list] of Object.entries(data)) if (list.length > 0) trimmed[key] = list.slice(-200);
    localStorage.setItem(pmKey(id), JSON.stringify(trimmed));
  } catch {
    /* storage blocked: private messages just will not persist */
  }
}

function saveBookmarks(servers: Servers) {
  try {
    // Never store passwords in browser storage. They stay in memory for the current session only.
    const list = Object.values(servers).map(({ config }) => {
      return {
        ...config,
        password: undefined,
        rememberPassword: false,
        query: { ...config.query, password: undefined },
      };
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    /* storage blocked: bookmarks just will not persist */
  }
}

export interface AudioDevices {
inputs: string[];
outputs: string[];
}

/** Lists microphones and speakers (desktop only; empty in the browser). */
export async function listAudioDevices(): Promise<AudioDevices> {
if (!IS_DESKTOP) return { inputs: [], outputs: [] };
try {
  return await invoke<AudioDevices>('list_audio_devices');
} catch {
  return { inputs: [], outputs: [] };
}
}

export function useBridge(onNotice: (message: string, code?: string) => void, onEvent?: (event: BridgeEvent) => void) {
  const [servers, dispatch] = useReducer(reducer, undefined, loadBookmarks);
  const [bridgeUp, setBridgeUp] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const noticeRef = useRef(onNotice);
  noticeRef.current = onNotice;
  // Sees every event, for the log files. Reads through a ref so it can change between renders.
  const eventRef = useRef(onEvent);
  eventRef.current = onEvent;

  useEffect(() => saveBookmarks(servers), [servers]);
  useEffect(() => {
    for (const s of Object.values(servers)) savePrivate(s.config.id, persistable(s));
  }, [servers]);

  // Desktop app: events come from the Rust core. Browser: a WebSocket to the Node bridge.
  useEffect(() => {
    if (IS_DESKTOP) {
      let unlisten: (() => void) | undefined;
      let stopped = false;
      setBridgeUp(true);
      listen<BridgeEvent>(DESKTOP_EVENT, (e) => {
        if (e.payload.type === 'notice') noticeRef.current(e.payload.message, e.payload.code);
        eventRef.current?.(e.payload);
        dispatch({ type: 'event', event: e.payload });
      }).then((off) => {
        if (stopped) off();
        else unlisten = off;
      });
      return () => {
        stopped = true;
        unlisten?.();
      };
    }

    if (STATIC_DEMO) {
      setBridgeUp(true);
      return;
    }

    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const open = () => {
      const ws = new WebSocket(BRIDGE_URL);
      wsRef.current = ws;
      ws.onopen = () => setBridgeUp(true);
      ws.onmessage = (e) => {
        try {
          const event = JSON.parse(e.data as string) as BridgeEvent;
          if (event.type === 'notice') noticeRef.current(event.message, event.code);
          eventRef.current?.(event);
          dispatch({ type: 'event', event });
        } catch {
          /* ignore garbage */
        }
      };
      ws.onclose = () => {
        setBridgeUp(false);
        dispatch({ type: 'bridgeDown' });
        if (!stopped) retry = setTimeout(open, 2000);
      };
    };
    open();

    return () => {
      stopped = true;
      clearTimeout(retry);
      const ws = wsRef.current;
      if (!ws) return;
      ws.onclose = null;
      // Closing a socket that is still connecting logs a browser warning (StrictMode mounts twice),
      // so wait for it to open and close it then.
      if (ws.readyState === WebSocket.CONNECTING) ws.onopen = () => ws.close();
      else ws.close();
    };
  }, []);

/** Desktop: turns the UI's messages into core actions. Browser: sends JSON over the WebSocket. */
  const send = useCallback((msg: Record<string, unknown>) => {
    if (IS_DESKTOP) {
      const action = toCoreAction(msg);
      if (!action) return false;
      invoke('send_action', { connId: msg.connId, action }).catch((err: unknown) =>
        noticeRef.current(String(err)),
      );
      return true;
    }
    if (STATIC_DEMO) return staticSend(msg);
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }, []);

  // Static demo: the same message flow as the Node bridge, but inside the page.
  const demoRef = useRef<Map<string, DemoSession>>(new Map());
  const staticSend = useCallback((msg: Record<string, unknown>) => {
    const emit = (event: Record<string, unknown>) => {
      const typed = event as unknown as BridgeEvent;
      if (typed.type === 'notice') noticeRef.current(typed.message, typed.code);
      dispatch({ type: 'event', event: typed });
    };
    const connId = String(msg.connId ?? '');
    if (msg.type === 'connect') {
      if (msg.mode !== 'demo') {
        emit({ type: 'status', connId, state: 'error', message: 'desktop-unsupported' });
        return true;
      }
      demoRef.current.get(connId)?.close();
      emit({ type: 'status', connId, state: 'connecting' });
      const session = createDemoSession(msg, emit);
      demoRef.current.set(connId, session);
      return true;
    }
    if (msg.type === 'disconnect') {
      demoRef.current.get(connId)?.close();
      demoRef.current.delete(connId);
      emit({ type: 'status', connId, state: 'disconnected' });
      return true;
    }
    const session = demoRef.current.get(connId);
    if (!session) return false;
    session.handle(msg);
    return true;
  }, []);

  const connect = useCallback(
    (config: ServerConfig) => {
      if (IS_DESKTOP) {
        if (config.mode === 'demo' || !config.address) {
          dispatch({
            type: 'event',
            event: {
              type: 'status',
              connId: config.id,
              state: 'error',
              message: 'desktop-unsupported',
            },
          });
          return;
        }
        invoke('connect_server', {
          connId: config.id,
          address: config.address,
          port: config.port,
          nickname: config.nickname,
          password: config.password || null,
        }).catch((err: unknown) => {
          dispatch({
            type: 'event',
            event: { type: 'status', connId: config.id, state: 'error', message: String(err) },
          });
        });
        return;
      }
      const ok = send({
        type: 'connect',
        connId: config.id,
        mode: config.mode,
        address: config.address,
        port: config.port,
        nickname: config.nickname,
        password: config.password,
        query: config.query,
      });
      if (!ok) {
        dispatch({
          type: 'event',
          event: { type: 'status', connId: config.id, state: 'error', message: 'bridge-down' },
        });
      }
    },
    [send],
  );

  const disconnect = useCallback(
    (id: string) => {
      send({ type: 'disconnect', connId: id });
    },
    [send],
  );

  const upsert = useCallback((config: ServerConfig) => dispatch({ type: 'upsert', config }), []);

  const remove = useCallback(
    (id: string) => {
      send({ type: 'disconnect', connId: id });
      dispatch({ type: 'remove', id });
    },
    [send],
  );

  const noteChannel = useCallback(
    (connId: string, channelId: number, text: string) =>
      dispatch({ type: 'channelSent', connId, channelId, text }),
    [],
  );

  const notePrivate = useCallback(
    (connId: string, peerId: number, text: string) =>
      dispatch({ type: 'privateSent', connId, peerId, text }),
    [],
  );

  const removePrivate = useCallback(
    (connId: string, peerId: number, msgId?: string) =>
      dispatch({ type: 'privateRemove', connId, peerId, msgId }),
    [],
  );

  const clearAllPrivate = useCallback(() => dispatch({ type: 'privateClearAll' }), []);

  return { servers, bridgeUp, connect, disconnect, upsert, remove, send, notePrivate, noteChannel, removePrivate, clearAllPrivate };
}

/**
 * Maps the UI's messages (the same ones the Node bridge understands) to actions of the
 * Rust core. Returns null for messages the desktop core does not support yet.
 */
export function toCoreAction(msg: Record<string, unknown>): Record<string, unknown> | null {
  switch (msg.type) {
    case 'disconnect':
      return { type: 'disconnect' };
    case 'joinChannel':
      return { type: 'join', channelId: msg.channelId };
    case 'setSelfState':
      return {
        type: 'setMuted',
        inputMuted: msg.inputMuted ?? null,
        outputMuted: msg.outputMuted ?? null,
      };
    case 'ptt':
      return { type: 'ptt', down: msg.down };
    case 'setAudioDevices':
      return { type: 'setAudioDevices', input: msg.input ?? null, output: msg.output ?? null };
    case 'setTransmit':
      return { type: 'setTransmit', mode: msg.mode };
    case 'setMicGain':
      return { type: 'setMicGain', gain: msg.gain };
    case 'setNoiseSuppression':
      return { type: 'setNoiseSuppression', on: msg.on };
    case 'setEchoCancel':
      return { type: 'setEchoCancel', on: msg.on };
    case 'setMicHighPass':
      return { type: 'setMicHighPass', on: msg.on };
    case 'setNoiseAmount':
      return { type: 'setNoiseAmount', amount: msg.amount };
    case 'setSpeakerVolume':
      return { type: 'setSpeakerVolume', volume: msg.volume };
    case 'setSpeakerLimiter':
      return { type: 'setSpeakerLimiter', on: msg.on };
    case 'setClientVolume':
      return {
        type: 'setClientVolume',
        clientId: msg.clientId,
        volume: msg.volume,
        muted: msg.muted ?? false,
      };
    case 'sendPrivate':
      return { type: 'chat', target: { kind: 'client', clientId: msg.clientId }, text: msg.text };
    case 'setAvatar':
      return { type: 'setAvatar', data: msg.data };
    case 'playSound':
      return { type: 'playSound', data: msg.data };
    case 'poke':
      return { type: 'poke', clientId: msg.clientId, message: msg.message };
    case 'kick':
      return { type: 'kick', clientId: msg.clientId, fromServer: !!msg.fromServer, reason: msg.reason };
    case 'ban':
      return { type: 'ban', clientId: msg.clientId, seconds: msg.seconds, reason: msg.reason };
    case 'moveClient':
      return { type: 'moveClient', clientId: msg.clientId, channelId: msg.channelId };
    case 'setAway':
      return { type: 'setAway', message: msg.message };
    case 'requestTalkPower':
      return { type: 'requestTalkPower', on: !!msg.on, message: msg.message };
    case 'grantTalkPower':
      return { type: 'grantTalkPower', clientId: msg.clientId, granted: !!msg.granted };
    case 'usePrivilegeKey':
      return { type: 'usePrivilegeKey', token: msg.token };
    case 'listFiles':
      return { type: 'listFiles' };
    case 'whisperToggle':
      return { type: 'whisperToggle', clientId: msg.clientId };
    case 'whisperClear':
      return { type: 'whisperClear' };
    case 'createChannel':
      return { type: 'createChannel', parentId: msg.parentId, name: msg.name, topic: msg.topic, password: msg.password };
    case 'editChannel':
      return { type: 'editChannel', channelId: msg.channelId, name: msg.name, topic: msg.topic, password: msg.password };
    case 'deleteChannel':
      return { type: 'deleteChannel', channelId: msg.channelId };
    case 'sendFile':
      return { type: 'sendFile', name: msg.name, data: msg.data };
    case 'fetchFile':
      return { type: 'fetchFile', name: msg.name, path: msg.path };
    case 'streamRequest':
      return { type: 'streamRequest', command: msg.command, arguments: msg.arguments };
    case 'sendMessage':
      // The core sends to the channel we are in; a channel id from another channel is not supported yet.
      return { type: 'chat', target: { kind: 'channel' }, text: msg.text };
    default:
      return null;
  }
}
