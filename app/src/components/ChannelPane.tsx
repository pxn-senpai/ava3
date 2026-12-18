import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  Headphones,
  Loader2,
  Lock,
  MicOff,
  MoonStar,
  MoreVertical,
  Volume2,
  VolumeX, MessageCircle, Copy, Hash } from 'lucide-react';
import { ContextMenu, type MenuEntry } from './ContextMenu';
import { userNumber } from './ProfileCard';
import { useSettings } from '../settings';
import { buildRows } from '../lib/tree';
import type { Client, Group, ServerState } from '../types';
import { roleColor, sortGroupsByRank } from '../lib/util';
import { ClientAvatar } from './ClientAvatar';
import { TagEditor } from './TagEditor';
import { getChannelTags, tagColor } from '../lib/tags';

import { ClientVolume } from './ClientVolume';
import { ModerateDialog, type ModKind } from './ModerateDialog';
import { ChannelDialog, type ChannelMode } from './ChannelDialog';
import { QueryPanel } from './QueryPanel';

interface Props {
  server: ServerState;
  /** Server groups, ranked highest first for the badges. */
  groups?: Group[];
  /** Server group icons by icon id (data URLs). */
  groupIcons?: Record<number, string>;
  /** Sends this person's volume or mute to the core (desktop audio). */
  onClientVolume?: (clientId: number, volume: number, muted: boolean) => void;
  /** Opens a private chat with this person. */
  onPrivate?: (clientId: number) => void;
  /** Sends a moderation or away action to the core (poke, kick, ban, move, away). */
  onModerate?: (action: Record<string, unknown>) => void;
  /** Creates, edits or deletes a channel (needs rights on the server). */
  onChannelAdmin?: (action: Record<string, unknown>) => void;
  selectedChannelId: number | null;
  onSelectChannel: (id: number) => void;
  onJoinChannel: (id: number) => void;
  onReconnect: () => void;
  onDisconnect: () => void;
  onEdit: () => void;
  onRemove: () => void;
}

export function ChannelPane({
  server,
  groups = [],
  groupIcons = {},
  selectedChannelId,
  onSelectChannel,
  onJoinChannel,
  onReconnect,
  onDisconnect,
  onEdit,
  onRemove,
  onClientVolume,
  onPrivate,
  onModerate,
  onChannelAdmin,
}: Props) {
  const [chDialog, setChDialog] = useState<{ mode: ChannelMode; channelId: number; name: string } | null>(null);
  const [queryOpen, setQueryOpen] = useState(false);
  const [mod, setMod] = useState<{ kind: ModKind; clientId?: number; name?: string } | null>(null);
  const { t } = useSettings();
  const copyText = (value: string) => {
    navigator.clipboard?.writeText(value).catch(() => {});
  };
  const [menuOpen, setMenuOpen] = useState(false);
  // Per-person volume set in this session. The core keeps it per connection, so reset on disconnect.
  const [gains, setGains] = useState<Record<number, { volume: number; muted: boolean }>>({});
  const [volOpen, setVolOpen] = useState<{ clientId: number; anchor: DOMRect } | null>(null);
  const [ctx, setCtx] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  // Bumped after tags change, so the channel rows read the new local tags.
  const [tagRev, setTagRev] = useState(0);
  const [tagEdit, setTagEdit] = useState<string | null>(null);
  useEffect(() => {
    if (server.status !== 'connected') {
      setGains({});
      setVolOpen(null);
    }
  }, [server.status]);
  const setGain = (clientId: number, next: { volume: number; muted: boolean }) => {
    setGains((g) => ({ ...g, [clientId]: next }));
    onClientVolume?.(clientId, next.volume, next.muted);
  };
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const snap = server.snapshot;
  const ownChannelId = snap?.clients.find((c) => c.isSelf)?.channelId;

  const rows = useMemo(() => {
    if (!snap) return [];
    const occupied = new Set(snap.clients.map((c) => c.channelId));
    return buildRows(snap.channels, occupied);
  }, [snap]);
  const clientsByChannel = useMemo(() => {
    const map = new Map<number, Client[]>();
    for (const c of snap?.clients ?? []) {
      const list = map.get(c.channelId) ?? [];
      list.push(c);
      map.set(c.channelId, list);
    }
    for (const list of map.values()) list.sort((a, b) => a.nickname.localeCompare(b.nickname));
    return map;
  }, [snap]);
  const sortedGroups = useMemo(() => sortGroupsByRank(groups), [groups]);

  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const message = server.message === 'bridge-down' ? t('bridgeDown') : server.message;

  return (
    <section className="pane">
      <header className="pane-head">
        <div className="pane-title">
          <strong>{snap?.server.name ?? server.config.name}</strong>
          <small dir="ltr">
            {server.config.address}:{server.config.port}
          </small>
        </div>
        <div className="menu-wrap">
          <button
            className="icon-btn"
            onClick={() => setMenuOpen((o) => !o)}
            aria-label={t('serverMenu')}
            aria-expanded={menuOpen}
          >
            <MoreVertical size={18} />
          </button>
          {menuOpen && (
            <>
              <div className="menu-cover" onClick={() => setMenuOpen(false)} />
              <ul className="menu" role="menu" onClick={() => setMenuOpen(false)}>
                <li role="menuitem" onClick={() => setQueryOpen(true)}>
                  {t('queryOpen')}
                </li>
                {server.status === 'connected' || server.status === 'connecting' ? (
                  <li role="menuitem" onClick={onDisconnect}>
                    {t('disconnect')}
                  </li>
                ) : (
                  <li role="menuitem" onClick={onReconnect}>
                    {t('reconnect')}
                  </li>
                )}
                <li role="menuitem" onClick={onEdit}>
                  {t('edit')}
                </li>
                <li role="menuitem" className="danger" onClick={onRemove}>
                  {t('remove')}
                </li>
              </ul>
            </>
          )}
        </div>
      </header>

      <div className="pane-scroll">
        {server.status === 'connecting' && (
          <div className="state-box">
            <Loader2 className="spin" size={22} />
            <p>{t('connecting')}</p>
          </div>
        )}

        {server.status === 'error' && (
          <div className="state-box error">
            <AlertTriangle size={22} />
            <strong>{t('errorTitle')}</strong>
            <p dir="auto">{message}</p>
            <button className="btn small" onClick={onReconnect}>
              {t('reconnect')}
            </button>
          </div>
        )}

        {server.status === 'disconnected' && (
          <div className="state-box">
            <p>{t('disconnected')}</p>
            <button className="btn small primary" onClick={onReconnect}>
              {t('connect')}
            </button>
          </div>
        )}

        {snap && server.status === 'connected' && rows.length === 0 && (
          <div className="state-box">
            <strong>{t('emptyChannelsTitle')}</strong>
            <small>{t('emptyChannelsHint')}</small>
          </div>
        )}

        {snap && server.status === 'connected' && (
          <ul className="channels">
            {rows.map((row) => {
              if (row.kind === 'category') {
                if (!row.label) return <li key={row.key} className="cat-line" />;
                const closed = collapsed.has(row.key);
                return (
                  <li key={row.key}>
                    <button
                      className={`cat${closed ? ' closed' : ''}`}
                      onClick={() => toggle(row.key)}
                      aria-expanded={!closed}
                      title={t('toggleCategory')}
                    >
                      <ChevronDown size={12} />
                      {row.label}
                    </button>
                  </li>
                );
              }

              if (row.category && collapsed.has(row.category)) return null;

              const ch = row.channel;
              const users = clientsByChannel.get(ch.id) ?? [];
              const hasSelf = users.some((u) => u.isSelf);
              return (
                <li key={row.key}>
                  <button
                    className={`channel${selectedChannelId === ch.id ? ' selected' : ''}${hasSelf ? ' joined' : ''}`}
                    style={{ paddingInlineStart: 10 + row.depth * 16 }}
                    onClick={() => onSelectChannel(ch.id)}
                    onDoubleClick={() => onJoinChannel(ch.id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      const items: MenuEntry[] = [
                        { label: t('channelTags'), icon: <Hash size={15} />, onSelect: () => setTagEdit(ch.name) },
                      ];
                      if (onChannelAdmin) {
                        items.push('sep');
                        items.push({ label: t('chSubCreate'), onSelect: () => setChDialog({ mode: 'create', channelId: ch.id, name: ch.name }) });
                        items.push({ label: t('chEdit'), onSelect: () => setChDialog({ mode: 'edit', channelId: ch.id, name: ch.name }) });
                        items.push({ label: t('chDelete'), danger: true, onSelect: () => setChDialog({ mode: 'delete', channelId: ch.id, name: ch.name }) });
                      }
                      setCtx({ x: e.clientX, y: e.clientY, items });
                    }}
                    title={ch.topic ? `${ch.topic} · ${t('joinHint')}` : t('joinHint')}
                  >
                    <span className="ch-ic">
                      {ch.password ? <Lock size={14} /> : <Volume2 size={15} />}
                    </span>
                    <span className="channel-name">{ch.name}</span>
                    {getChannelTags(ch.name).length > 0 && (
                      <span className="tag-row" data-rev={tagRev}>
                        {getChannelTags(ch.name).map((tag) => (
                          <span key={tag} className="tag-chip" style={{ '--tag': tagColor(tag) } as React.CSSProperties}>{tag}</span>
                        ))}
                      </span>
                    )}
                    {ch.maxClients ? (
                      <small className={`count${ch.maxClients && users.length >= ch.maxClients ? ' full' : ''}`}>
                        {users.length}/{ch.maxClients}
                      </small>
                    ) : null}
                  </button>
                  {users.length > 0 && (
                    <ul className="channel-users" style={{ paddingInlineStart: 28 + row.depth * 16 }}>
                      {users.map((u) => (
                        <li
                          key={u.id}
                          className={`${u.away ? 'away' : ''}${!u.isSelf ? ' can-adjust' : ''}`}
                          onClick={(e) => {
                            if (u.isSelf) return;
                            setVolOpen({ clientId: u.id, anchor: e.currentTarget.getBoundingClientRect() });
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            const rect = e.currentTarget.getBoundingClientRect();
                            const items: MenuEntry[] = [];
                            if (!u.isSelf) {
                              if (onPrivate) items.push({ label: t('privateChat'), icon: <MessageCircle size={15} />, onSelect: () => onPrivate(u.id) });
                              items.push({ label: t('adjustVolume'), icon: <Volume2 size={15} />, onSelect: () => setVolOpen({ clientId: u.id, anchor: rect }) });
                              items.push('sep');
                              if (onModerate) {
                                const ask = (kind: ModKind) => () => setMod({ kind, clientId: u.id, name: u.nickname });
                                items.push({ label: t('modPoke'), onSelect: ask('poke') });
                                const whispering = (server.whisperTo ?? []).includes(u.id);
                                items.push({
                                  label: `${whispering ? '✓ ' : ''}${t('whisperToggle')}`,
                                  onSelect: () => onModerate({ type: 'whisperToggle', clientId: u.id }),
                                });
                                if (ownChannelId !== undefined && u.channelId !== ownChannelId) {
                                  items.push({
                                    label: t('modMove'),
                                    onSelect: () => onModerate({ type: 'moveClient', clientId: u.id, channelId: ownChannelId }),
                                  });
                                }
                                items.push({ label: t('modKick'), danger: true, onSelect: ask('kick') });
                                items.push({ label: t('modKickServer'), danger: true, onSelect: ask('kickServer') });
                                items.push({ label: t('modBan'), danger: true, onSelect: ask('ban') });
                                items.push({
                                  label: t('modTalkGrant'),
                                  onSelect: () => onModerate({ type: 'grantTalkPower', clientId: u.id, granted: true }),
                                });
                                items.push({
                                  label: t('modTalkTake'),
                                  onSelect: () => onModerate({ type: 'grantTalkPower', clientId: u.id, granted: false }),
                                });
                                items.push('sep');
                              }
                            } else if (onModerate) {
                              items.push({ label: t('modAway'), onSelect: () => setMod({ kind: 'away' }) });
                              if ((server.whisperTo ?? []).length > 0) {
                                items.push({ label: t('whisperClear'), onSelect: () => onModerate({ type: 'whisperClear' }) });
                              }
                              items.push({ label: t('modTalkRequest'), onSelect: () => setMod({ kind: 'talk' }) });
                              items.push({
                                label: t('modTalkCancel'),
                                onSelect: () => onModerate({ type: 'requestTalkPower', on: false }),
                              });
                              items.push({ label: t('modUseToken'), onSelect: () => setMod({ kind: 'token' }) });
                              if (u.away) items.push({ label: t('modAwayBack'), onSelect: () => onModerate({ type: 'setAway', message: null }) });
                              items.push('sep');
                            }
                            items.push({ label: t('copyName'), icon: <Copy size={15} />, onSelect: () => copyText(u.nickname) });
                            items.push({ label: t('copyNumId'), icon: <Hash size={15} />, onSelect: () => copyText(userNumber(u)) });
                            setCtx({ x: e.clientX, y: e.clientY, items });
                          }}
                        >
                          <ClientAvatar clientId={u.id} name={u.nickname} size={22} talking={u.talking} dim={u.away} />
                          <span className="u-main">
                            <span className="u-name">{u.nickname}</span>
                            {(() => {
                              const roles = sortedGroups.filter((g) => u.groupIds.includes(g.id));
                              if (roles.length === 0) return null;
                              return (
                                <span className="rank-badges" title={roles.map((g) => g.name).join('، ')}>
                                  {roles.slice(0, 3).map((g) => (
                                    <i key={g.id} style={{ background: roleColor(g, sortedGroups) }}>
                                      {g.iconId && groupIcons[g.iconId] ? (
                                        <img src={groupIcons[g.iconId]} alt={g.name} />
                                      ) : (
                                        g.name.charAt(0).toUpperCase()
                                      )}
                                    </i>
                                  ))}
                                  {roles.length > 3 && <i className="more">+{roles.length - 3}</i>}
                                </span>
                              );
                            })()}
                            {u.talking && (
                              <span className="wave" aria-hidden="true">
                                <i />
                                <i />
                                <i />
                                <i />
                                <i />
                              </span>
                            )}
                            {u.inputMuted && <MicOff size={13} aria-label={t('mute')} />}
                            {u.outputMuted && <Headphones size={13} aria-label={t('deafen')} />}
                            {u.away && <MoonStar size={13} aria-label={t('away')} />}
                            {gains[u.id]?.muted && <VolumeX size={13} className="vol-flag" aria-label={t('volMuted')} />}
                            {!gains[u.id]?.muted && gains[u.id] && gains[u.id].volume !== 1 && (
                              <small className="vol-flag">{Math.round(gains[u.id].volume * 100)}%</small>
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {ctx && <ContextMenu x={ctx.x} y={ctx.y} items={ctx.items} onClose={() => setCtx(null)} />}
      {tagEdit && (
        <TagEditor channelName={tagEdit} onClose={() => setTagEdit(null)} onSaved={() => setTagRev((n) => n + 1)} />
      )}
      {volOpen && (() => {
        const person = snap?.clients.find((c) => c.id === volOpen.clientId);
        if (!person) return null;
        const g = gains[person.id] ?? { volume: 1, muted: false };
        return (
          <ClientVolume
            clientId={person.id}
            nickname={person.nickname}
            volume={g.volume}
            muted={g.muted}
            anchor={volOpen.anchor}
            onChange={(next) => setGain(person.id, next)}
            onClose={() => setVolOpen(null)}
          />
        );
      })()}
      {queryOpen && <QueryPanel server={server.config} onClose={() => setQueryOpen(false)} />}
      {chDialog && (
        <ChannelDialog
          mode={chDialog.mode}
          channelName={chDialog.name}
          onClose={() => setChDialog(null)}
          onConfirm={({ name, topic, password }) => {
            if (!onChannelAdmin) return;
            if (chDialog.mode === 'create') {
              onChannelAdmin({ type: 'createChannel', parentId: chDialog.channelId, name, topic, password: password ?? undefined });
            } else if (chDialog.mode === 'edit') {
              onChannelAdmin({
                type: 'editChannel',
                channelId: chDialog.channelId,
                name: name || undefined,
                topic: topic || undefined,
                password: password ?? undefined,
              });
            } else {
              onChannelAdmin({ type: 'deleteChannel', channelId: chDialog.channelId });
            }
          }}
        />
      )}
      {mod && (
        <ModerateDialog
          kind={mod.kind}
          name={mod.name}
          onClose={() => setMod(null)}
          onConfirm={({ text, seconds }) => {
            if (!onModerate) return;
            if (mod.kind === 'away') onModerate({ type: 'setAway', message: text || null });
            else if (mod.kind === 'talk') onModerate({ type: 'requestTalkPower', on: true, message: text });
            else if (mod.kind === 'token') onModerate({ type: 'usePrivilegeKey', token: text });
            else if (mod.kind === 'poke') onModerate({ type: 'poke', clientId: mod.clientId, message: text });
            else if (mod.kind === 'ban') onModerate({ type: 'ban', clientId: mod.clientId, seconds, reason: text });
            else onModerate({ type: 'kick', clientId: mod.clientId, fromServer: mod.kind === 'kickServer', reason: text });
          }}
        />
      )}
    </section>
  );
}
