// These types mirror the JSON messages in docs/protocol.md.
// Keep the two in sync: they are the contract between the UI and whatever sits behind it
// (the Node bridge in stage 1, a Rust core later).

export type ConnState = 'connecting' | 'connected' | 'disconnected' | 'error';

export interface Channel {
  id: number;
  parentId: number; // 0 = top level
  order: number; // position among siblings, 0 is first
  name: string;
  topic?: string;
  maxClients?: number;
  password?: boolean;
  isSpacer?: boolean; // TeamSpeak "[cspacer]Title" channels, shown as category headers
}

export interface FileEntry {
  name: string;
  size: number;
  isFile: boolean;
  /** Unix time in seconds. */
  modified: number;
}

export interface Client {
  id: number;
  /** Stable identity used to pick a character avatar when there is no picture. */
  avatarKey?: string;
  channelId: number;
  nickname: string;
  talking?: boolean;
  inputMuted?: boolean;
  outputMuted?: boolean;
  away?: boolean;
  awayMessage?: string;
  groupIds: number[];
  isSelf?: boolean;
  /** ServerQuery client: always shown with the bots. */
  isQuery?: boolean;
}

export interface Group {
  id: number;
  name: string;
  sortId: number; // lower = more important
  color?: string;
  /** The server's icon for this group (0 = none). */
  iconId?: number;
}

export interface Snapshot {
  selfId: number; // 0 when we are not a visible user (ServerQuery mode)
  server: { name: string; welcome?: string; version?: string };
  groups: Group[];
  channels: Channel[];
  clients: Client[];
}

export interface ChatMessage {
  id: string;
  from: { id: number; nickname: string };
  text: string;
  ts: number;
  /** True for messages we sent ourselves. Our client id changes on every connection, so the id alone is not enough. */
  fromSelf?: boolean;
}

export interface StreamCommandEvent {
  command: string;
  arguments: [string, string][];
  receivedAt: number;
}

/** demo: invented data. teamspeak: a real voice connection (desktop app). serverquery: read-only (browser). */
export type ConnectMode = 'demo' | 'serverquery' | 'teamspeak';

export interface ServerConfig {
  id: string;
  mode: ConnectMode;
  name: string; // label shown in the UI
  address: string;
  port: number; // TeamSpeak voice port, 9987 by default
  nickname: string;
  password?: string;
  rememberPassword?: boolean;
  query: {
    port: number; // ServerQuery port, 10011 by default
    protocol: 'raw' | 'ssh';
    username?: string;
    password?: string;
  };
}

export interface ServerState {
  config: ServerConfig;
  status: ConnState;
  message?: string;
  snapshot?: Snapshot;
  messages: Record<number, ChatMessage[]>; // by channel id
  /** Private conversations, by the other person's client id. */
  privateMessages?: Record<number, ChatMessage[]>;
  /** Saved private conversations of people who are not online now, by their stable identity key. */
  privateArchive?: Record<string, ChatMessage[]>;
  /** The stable identity key of each client id seen in this connection. */
  pmKeys?: Record<number, string>;
  /** Avatar pictures from the server, by client id (data URLs). */
  avatars?: Record<number, string>;
  /** Server group icons, by icon id (data URLs). */
  groupIcons?: Record<number, string>;
  /** Files in this channel's file area (the last list we asked for). */
  files?: FileEntry[];
  /** The folder that the file list above is for. */
  filesPath?: string;
  /** Client ids we are whispering to (voice only they hear). */
  whisperTo?: number[];
  /** Client ids of people sending voice right now (speaking indicator). */
  talkingIds?: number[];
  /** Recent TS6 screen-share signalling commands, consumed by the stream UI. */
  streamCommands?: StreamCommandEvent[];
}

/** Messages the bridge sends to the UI. */
export type BridgeEvent =
  | { type: 'status'; connId: string; state: ConnState; message?: string; code?: string }
  | ({ type: 'snapshot'; connId: string } & Snapshot)
  | { type: 'clientPatch'; connId: string; clientId: number; changes: Partial<Client> }
  | { type: 'message'; connId: string; channelId: number; pmWith?: number; message: ChatMessage }
  | { type: 'notice'; connId: string; code: string; message: string }
  | { type: 'avatar'; connId: string; clientId: number; dataUrl: string }
  | { type: 'groupIcon'; connId: string; iconId: number; dataUrl: string }
  | { type: 'fileList'; connId: string; path: string; entries: FileEntry[] }
  | { type: 'whisperTargets'; connId: string; clientIds: number[] }
  | { type: 'talking'; connId: string; clientIds: number[] }
  | { type: 'streamCommand'; connId: string; command: string; arguments: [string, string][] };
