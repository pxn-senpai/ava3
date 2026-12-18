import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, ReactNode } from 'react';
import { Hash, Search, SendHorizontal, SmilePlus, Trash2, X, CornerUpLeft, Copy, Pin, MessageCircle, Paperclip, FolderDown, Volume2, Plus, Folder } from 'lucide-react';
import { addPad, loadPads, removePad, type PadClip } from '../lib/soundpad';
import { ContextMenu, type MenuEntry } from './ContextMenu';
import { useSettings } from '../settings';
import { formatDay, formatTime } from '../lib/util';
import type { Channel, ChatMessage, FileEntry } from '../types';
import { ClientAvatar } from './ClientAvatar';
import { Avatar } from './Avatar';
import { EmojiPicker } from './EmojiPicker';
import { GifPicker } from './GifPicker';

/** A message that is only a link to a GIF from Giphy is shown as the picture. */
function gifUrl(text: string): string | null {
  const t = text.trim();
  if (/\s/.test(t) || !t.startsWith('https://')) return null;
  try {
    const u = new URL(t);
    return /(^|\.)giphy\.com$/.test(u.hostname) && /\.gif$/i.test(u.pathname) ? u.href : null;
  } catch {
    return null;
  }
}

/** A letter, digit or underscore: characters a nickname continues into. */
const WORD_CHAR = /[\p{L}\p{N}_]/u;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Where `@name` stands on its own in the text. "@Ali" is not a mention inside "@Alireza" or
 * "mail@ali.com", so the characters on both sides are checked too.
 */
function mentionRanges(text: string, name: string): [number, number][] {
  if (!name) return [];
  const re = new RegExp(`@${escapeRegExp(name)}`, 'giu');
  const ranges: [number, number][] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const start = match.index;
    const end = start + match[0].length;
    const before = start > 0 ? text[start - 1] : '';
    const after = end < text.length ? text[end] : '';
    if (!WORD_CHAR.test(before) && !WORD_CHAR.test(after)) ranges.push([start, end]);
    re.lastIndex = start + 1;
  }
  return ranges;
}

/** Is `name` mentioned in this text as a whole-word @name? */
export function mentions(text: string, name: string): boolean {
  return mentionRanges(text, name).length > 0;
}

/** Shows the text, with @name highlighted when it is you. */
function Text({ text, name }: { text: string; name: string }) {
  const ranges = mentionRanges(text, name);
  if (ranges.length === 0) return <p dir="auto">{text}</p>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) parts.push(<span key={`t${at}`}>{text.slice(at, start)}</span>);
    parts.push(
      <mark key={`m${start}`} className="mention-tag">
        {text.slice(start, end)}
      </mark>,
    );
    at = end;
  }
  if (at < text.length) parts.push(<span key="tail">{text.slice(at)}</span>);
  return <p dir="auto">{parts}</p>;
}

interface Reaction {
  count: number;
  mine: boolean;
}

interface Props {
  channel: Channel | null;
  messages: ChatMessage[];
  selfId: number;
  /** Your own nickname, used to find @mentions. */
  selfName: string;
  canSend: boolean;
  onSend: (text: string) => void;
  /** Name of the person in a private conversation. When set, `channel` is null. */
  privateWith?: string;
  /** Removes one message of a private conversation from this computer. */
  onDeleteMessage?: (msgId: string) => void;
  /** Sends a file to the file area of this channel. */
  onSendFile?: (file: File) => void;
  /** Plays a sound-pad clip (base64 WAV) to the channel. */
  onPlayPad?: (data: string) => void;
  /** Downloads a file by name from the file area of this channel. */
  onFetchFile?: (name: string, path?: string) => void;
  /** The files in this channel's file area, and a request to refresh them. */
  files?: FileEntry[];
  onListFiles?: (path?: string) => void;
}

/** The folder above `folder` (for example /a/b/ gives /a/). */
function parentFolder(folder: string): string {
  const parts = folder.split('/').filter(Boolean);
  parts.pop();
  return parts.length ? `/${parts.map((p) => `${p}/`).join('')}` : '/';
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ChatArea({ channel, messages, selfId, selfName, canSend, onSend, privateWith, onDeleteMessage, onSendFile, onFetchFile, onPlayPad, files, onListFiles }: Props) {
  const { t, lang } = useSettings();
  const [draft, setDraft] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [panel, setPanel] = useState<'emoji' | 'gif' | 'file' | 'pad' | null>(null);
  const [folder, setFolder] = useState('/');
  // Ask the core for the file list each time the file panel opens.
  useEffect(() => {
    if (panel === 'file') onListFiles?.(folder);
  }, [panel]);
  const [pads, setPads] = useState<PadClip[]>([]);
  const [padPlaying, setPadPlaying] = useState<string | null>(null);
  const [padMsg, setPadMsg] = useState<string | null>(null);
  const padInput = useRef<HTMLInputElement>(null);
  const [fetchName, setFetchName] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const closePanel = useCallback(() => setPanel(null), []);

  // Reactions are kept on this computer only: TeamSpeak has no reaction message type.
  const [reactions, setReactions] = useState<Record<string, Record<string, Reaction>>>({});
  const [reactFor, setReactFor] = useState<string | null>(null);
  const closeReact = useCallback(() => setReactFor(null), []);

  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  // Two clicks on the trash icon delete a message (the first click arms it).
  const [armedMsg, setArmedMsg] = useState<string | null>(null);
  // Message the user is replying to (shown above the input).
  const [replyTo, setReplyTo] = useState<(typeof messages)[number] | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);

  // A new room or person starts with a clean search.
  useEffect(() => {
    setQuery('');
    setSearchOpen(false);
    setArmedMsg(null);
    setReplyTo(null);
    setMenu(null);
  }, [channel?.id, privateWith]);

  // Keep the newest message in view.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, channel?.id]);

  // Put text where the cursor is, then move the cursor after it.
  const insertText = (text: string) => {
    const el = inputRef.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    setDraft(draft.slice(0, start) + text + draft.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + text.length, start + text.length);
    });
  };

  const toggleReaction = (msgId: string, emoji: string) => {
    setReactions((prev) => {
      const msg = prev[msgId] ?? {};
      const cur = msg[emoji] ?? { count: 0, mine: false };
      const mine = !cur.mine;
      const count = cur.count + (mine ? 1 : -1);
      const nextMsg = { ...msg };
      if (count <= 0) delete nextMsg[emoji];
      else nextMsg[emoji] = { count, mine };
      return { ...prev, [msgId]: nextMsg };
    });
  };

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || !canSend) return;
    // TeamSpeak has no reply threads, so a reply is sent as a mention of the person.
    onSend(replyTo ? `@${replyTo.from.nickname} ${text}` : text);
    setReplyTo(null);
    setDraft('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends, Shift+Enter makes a new line. Do not send while an IME is composing (Persian/Arabic keyboards).
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  if (!channel && !privateWith) {
    return (
      <section className="chat">
        <div className="chat-empty">{t('noMessages')}</div>
      </section>
    );
  }

  const q = query.trim().toLowerCase();
  const shown = q ? messages.filter((m) => m.text.toLowerCase().includes(q)) : messages;

  return (
    <section className="chat">
      <header className="chat-head">
        {privateWith ? (
          <>
            <strong>{privateWith}</strong>
            <span className="topic">{t('privateMessage')}</span>
          </>
        ) : (
          <>
            <Hash size={20} />
            <strong>{channel?.name}</strong>
            {channel?.topic && <span className="topic" dir="auto">{channel.topic}</span>}
          </>
        )}
        <div className="chat-head-tools">
          {searchOpen ? (
            <label className="chat-search">
              <Search size={14} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('searchMessages')}
                autoFocus
                onKeyDown={(e) => e.key === 'Escape' && (setSearchOpen(false), setQuery(''))}
              />
              <button
                type="button"
                className="icon-btn"
                aria-label={t('close')}
                onClick={() => {
                  setSearchOpen(false);
                  setQuery('');
                }}
              >
                <X size={14} />
              </button>
            </label>
          ) : (
            <button
              type="button"
              className="icon-btn"
              aria-label={t('searchMessages')}
              title={t('searchMessages')}
              onClick={() => setSearchOpen(true)}
            >
              <Search size={18} />
            </button>
          )}
        </div>
      </header>

      <div className="chat-scroll">
        {privateWith ? (
          <div className="chat-start private">
            <Avatar name={privateWith} size={76} />
            <h3>{privateWith}</h3>
            <p>{t('privateBeginning')}</p>
          </div>
        ) : (
          <div className="chat-start">
            <div className="cs-icon">
              <Hash size={28} />
            </div>
            <h3>{channel?.name}</h3>
            <p>{t('beginning')}</p>
          </div>
        )}

        {messages.length === 0 && !privateWith && (
          <div className="chat-blank">
            <span className="chat-blank-icon" aria-hidden="true"><MessageCircle size={22} /></span>
            <strong>{t('noMessagesTitle')}</strong>
            <small>{t('noMessagesHint')}</small>
          </div>
        )}
        {messages.length > 0 && shown.length === 0 && <p className="chat-none">{t('noSearchResults')}</p>}

        {shown.map((m, i) => {
          const prev = shown[i - 1];
          const newDay = !prev || formatDay(prev.ts, lang) !== formatDay(m.ts, lang);
          // Same sender within 5 minutes: show as a continuation without repeating the name.
          const grouped = !newDay && prev && prev.from.id === m.from.id && m.ts - prev.ts < 5 * 60_000;
          const mentioned = mentions(m.text, selfName) && !m.fromSelf && m.from.id !== selfId;
          const msgReactions = reactions[m.id] ?? {};
          return (
            <div key={m.id}>
              {newDay && <div className="day-sep"><span>{formatDay(m.ts, lang)}</span></div>}
              <article
                className={`msg${grouped ? ' grouped' : ''}${m.fromSelf || m.from.id === selfId ? ' mine' : ''}${mentioned ? ' mention' : ''}`}
                onContextMenu={(e) => {
                  e.preventDefault();
                  const items: MenuEntry[] = [
                    { label: t('reply'), icon: <CornerUpLeft size={15} />, onSelect: () => { setReplyTo(m); inputRef.current?.focus(); } },
                    { label: t('copyText'), icon: <Copy size={15} />, onSelect: () => navigator.clipboard?.writeText(m.text).catch(() => {}) },
                    { label: t('copyMsgId'), icon: <Hash size={15} />, onSelect: () => navigator.clipboard?.writeText(m.id).catch(() => {}) },
                    { label: t('react'), icon: <SmilePlus size={15} />, onSelect: () => setReactFor(m.id) },
                    'sep',
                    { label: t('pinMsg'), icon: <Pin size={15} />, disabled: true, hint: t('needsServer') },
                  ];
                  if (privateWith && onDeleteMessage) {
                    items.push({ label: t('deleteMsg'), icon: <Trash2 size={15} />, danger: true, onSelect: () => onDeleteMessage(m.id) });
                  }
                  setMenu({ x: e.clientX, y: e.clientY, items });
                }}
              >
                {grouped ? (
                  <time className="msg-time-side">{formatTime(m.ts, lang)}</time>
                ) : (
                  <ClientAvatar clientId={m.from.id} name={m.from.nickname} size={38} />
                )}
                <div className="msg-main">
                  {!grouped && (
                    <header>
                      <strong>{m.from.nickname}</strong>
                      <time>{formatTime(m.ts, lang)}</time>
                    </header>
                  )}
                  {/* React escapes the text, so a message can never inject HTML. dir="auto" picks RTL or LTR per message. */}
                  {gifUrl(m.text) ? (
                    <img className="msg-gif" src={gifUrl(m.text)!} alt="GIF" loading="lazy" />
                  ) : (
                    <Text text={m.text} name={selfName} />
                  )}
                  {Object.keys(msgReactions).length > 0 && (
                    <div className="reactions">
                      {Object.entries(msgReactions).map(([emoji, r]) => (
                        <button
                          key={emoji}
                          type="button"
                          className={`reaction${r.mine ? ' mine' : ''}`}
                          title={t('reactLocal')}
                          onClick={() => toggleReaction(m.id, emoji)}
                        >
                          {emoji} <span>{r.count}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="msg-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={t('reply')}
                    title={t('reply')}
                    onClick={() => {
                      setReplyTo(m);
                      inputRef.current?.focus();
                    }}
                  >
                    <CornerUpLeft size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={t('react')}
                    title={t('react')}
                    onClick={() => setReactFor((cur) => (cur === m.id ? null : m.id))}
                  >
                    <SmilePlus size={16} />
                  </button>
                  {privateWith && onDeleteMessage && (
                    <button
                      type="button"
                      className={`icon-btn msg-del${armedMsg === m.id ? ' armed' : ''}`}
                      aria-label={armedMsg === m.id ? t('deleteConfirm') : t('deleteMsg')}
                      title={armedMsg === m.id ? t('deleteConfirm') : t('deleteMsg')}
                      onClick={() => {
                        if (armedMsg === m.id) {
                          setArmedMsg(null);
                          onDeleteMessage(m.id);
                        } else {
                          setArmedMsg(m.id);
                        }
                      }}
                      onBlur={() => setArmedMsg((cur) => (cur === m.id ? null : cur))}
                    >
                      {armedMsg === m.id ? t('deleteConfirm') : <Trash2 size={15} />}
                    </button>
                  )}
                </div>
                {reactFor === m.id && (
                  <div className="react-anchor">
                    <EmojiPicker
                      onPick={(emoji) => {
                        toggleReaction(m.id, emoji);
                        closeReact();
                      }}
                      onClose={closeReact}
                    />
                  </div>
                )}
              </article>
            </div>
          );
        })}
        <div ref={endRef} />
      </div>

      <form className="composer" onSubmit={submit}>
        {replyTo && (
          <div className="reply-bar" role="status">
            <span className="reply-bar-line" />
            <div className="reply-bar-text">
              <b>
                {t('replyTo')} {replyTo.from.nickname}
              </b>
              <p>{replyTo.text}</p>
            </div>
            <button type="button" className="icon-btn" aria-label={t('replyCancel')} title={t('replyCancel')} onClick={() => setReplyTo(null)}>
              <X size={16} />
            </button>
          </div>
        )}
        {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
        {panel === 'emoji' && <EmojiPicker onPick={(e) => insertText(e)} onClose={closePanel} />}
        {panel === 'file' && (
          <div className="file-panel" role="group">
            <div className="file-crumb">
              {folder !== '/' && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={t('fileUp')}
                  title={t('fileUp')}
                  onClick={() => {
                    const up = parentFolder(folder);
                    setFolder(up);
                    onListFiles?.(up);
                  }}
                >
                  ↑
                </button>
              )}
              <span dir="ltr">{folder}</span>
            </div>
            {files && files.length > 0 ? (
              <ul className="file-list">
                {files.map((f) => (
                  <li key={f.name}>
                    {f.isFile ? (
                      <button
                        type="button"
                        onClick={() => {
                          onFetchFile?.(f.name, folder);
                          setPanel(null);
                        }}
                        disabled={!onFetchFile}
                      >
                        <span className="file-name-text" dir="auto">{f.name}</span>
                        <em>{formatSize(f.size)}</em>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          const next = `${folder}${f.name}/`;
                          setFolder(next);
                          onListFiles?.(next);
                        }}
                      >
                        <span className="file-name-text" dir="auto"><Folder size={14} /> {f.name}</span>
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="file-empty">{t('fileNone')}</p>
            )}
            <input
              className="file-name"
              value={fetchName}
              onChange={(e) => setFetchName(e.target.value)}
              placeholder={t('fileNamePh')}
              dir="auto"
            />
            <button
              type="button"
              className="icon-btn"
              disabled={!fetchName.trim() || !onFetchFile}
              aria-label={t('fileGet')}
              title={t('fileGet')}
              onClick={() => {
                onFetchFile?.(fetchName.trim());
                setFetchName('');
                setPanel(null);
              }}
            >
              <FolderDown size={18} />
            </button>
          </div>
        )}
        {panel === 'pad' && (
          <div className="pad-panel" role="group" aria-label={t('padTitle')}>
            <div className="pad-head">
              <b>{t('padTitle')}</b>
              <button type="button" className="pad-add" onClick={() => padInput.current?.click()}>
                <Plus size={15} /> {t('padAdd')}
              </button>
              <input
                ref={padInput}
                type="file"
                accept=".wav,audio/wav"
                hidden
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  const res = await addPad(file);
                  if (res.ok) {
                    setPads(loadPads());
                    setPadMsg(null);
                  } else {
                    setPadMsg(t(res.reason === 'big' ? 'padBig' : res.reason === 'full' ? 'padFull' : res.reason === 'type' ? 'padType' : 'padSave'));
                  }
                }}
              />
            </div>
            {padMsg && <p className="pad-msg" role="status">{padMsg}</p>}
            {pads.length === 0 ? (
              <p className="pad-empty">{t('padEmpty')}</p>
            ) : (
              <div className="pad-grid">
                {pads.map((c, i) => (
                  <div key={c.id} className={`pad-tile${padPlaying === c.id ? ' live' : ''}`}>
                    <button
                      type="button"
                      className="pad-play"
                      disabled={!onPlayPad}
                      title={c.name}
                      aria-label={`${t('padPlayed')}: ${c.name}`}
                      onClick={() => {
                        onPlayPad?.(c.data);
                        setPadPlaying(c.id);
                        window.setTimeout(() => setPadPlaying((p) => (p === c.id ? null : p)), Math.max(300, c.seconds * 1000));
                      }}
                    >
                      <Volume2 size={16} />
                      <span>{c.name}</span>
                    </button>
                    <small>
                      {i + 1} · {c.seconds ? `${c.seconds}s` : ''}
                    </small>
                    <button
                      type="button"
                      className="pad-del"
                      aria-label={t('padRemove')}
                      title={t('padRemove')}
                      onClick={() => setPads(removePad(c.id))}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {panel === 'gif' && (
          <GifPicker
            onPick={(url) => {
              onSend(url);
              setPanel(null);
            }}
            onClose={closePanel}
          />
        )}
        {!privateWith && onSendFile && (
          <button
            type="button"
            className="icon-btn"
            aria-label={t('fileSend')}
            title={t('fileSend')}
            disabled={!canSend}
            onClick={() => fileInput.current?.click()}
          >
            <Paperclip size={18} />
          </button>
        )}
        {!privateWith && onPlayPad && (
          <button
            type="button"
            className="icon-btn"
            aria-label={t('padOpen')}
            title={t('padOpen')}
            disabled={!canSend}
            onClick={() => {
              if (panel !== 'pad') setPads(loadPads());
              setPanel((p) => (p === 'pad' ? null : 'pad'));
            }}
          >
            <Volume2 size={18} />
          </button>
        )}
        {!privateWith && onFetchFile && (
          <button
            type="button"
            className="icon-btn"
            aria-label={t('fileGet')}
            title={t('fileGet')}
            disabled={!canSend}
            onClick={() => setPanel((p) => (p === 'file' ? null : 'file'))}
          >
            <FolderDown size={18} />
          </button>
        )}
        <input
          ref={fileInput}
          type="file"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) onSendFile?.(file);
          }}
        />
        <button
          type="button"
          className="icon-btn"
          aria-label={t('emoji')}
          title={t('emoji')}
          disabled={!canSend}
          onClick={() => setPanel((p) => (p === 'emoji' ? null : 'emoji'))}
        >
          <SmilePlus size={18} />
        </button>
        <button
          type="button"
          className="gif-btn"
          aria-label={t('gif')}
          title={t('gif')}
          disabled={!canSend}
          onClick={() => setPanel((p) => (p === 'gif' ? null : 'gif'))}
        >
          GIF
        </button>
        <textarea
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={
            canSend
              ? privateWith
                ? `${t('privateTo')} ${privateWith}`
                : `${t('chatPlaceholder')} #${channel?.name}`
              : t('chatReadOnly')
          }
          disabled={!canSend}
          rows={1}
          maxLength={1000}
          // Empty box: follow the page direction so the placeholder reads right-to-left in Persian.
          dir={draft ? 'auto' : document.documentElement.dir || 'auto'}
          aria-label={t('chatPlaceholder')}
        />
        <button className="icon-btn send" type="submit" disabled={!canSend || !draft.trim()} aria-label={t('send')}>
          <SendHorizontal size={18} />
        </button>
      </form>
    </section>
  );
}
