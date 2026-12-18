import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from './Modal';
import { getRoleColorOverride, setRoleColorOverride } from '../lib/tags';
import { Headphones, MicOff, MoonStar } from 'lucide-react';
import { useSettings } from '../settings';
import { roleColor, sortGroupsByRank } from '../lib/util';
import type { Channel, ChatMessage, Client, Group } from '../types';
import { ClientAvatar } from './ClientAvatar';
import { ProfileCard } from './ProfileCard';

interface Props {
  /** Extra class, used by the phone drawer. */
  className?: string;
  clients: Client[];
  groups: Group[];
  /** Server group icons by icon id (data URLs). */
  groupIcons: Record<number, string>;
  channels: Channel[];
  /** Private conversations, by client id (for the last message shown in the panel). */
  privateMessages?: Record<number, ChatMessage[]>;
  onMessage?: (clientId: number) => void;
  onJoinChannel?: (channelId: number) => void;
}

interface Section {
  key: string;
  title: string;
  members: { client: Client; color?: string }[];
}

/** Server query clients and the names the user marked as music bots. */
function isBot(c: Client, botNames: string[]): boolean {
  if (c.isQuery) return true;
  const nick = c.nickname.trim().toLowerCase();
  return botNames.some((n) => n.trim().toLowerCase() === nick);
}

export function MemberList({ className, clients, groups, groupIcons, channels, privateMessages, onMessage, onJoinChannel }: Props) {
  const { t, botNames, setBotNames } = useSettings();

  // Mark or unmark a person as a music bot (kept on this computer, by nickname).
  const toggleBot = (nickname: string) => {
    const key = nickname.trim().toLowerCase();
    const marked = botNames.some((n) => n.trim().toLowerCase() === key);
    setBotNames(marked ? botNames.filter((n) => n.trim().toLowerCase() !== key) : [...botNames, nickname]);
  };
  const [open, setOpen] = useState<{ client: Client; anchor: DOMRect } | null>(null);
  const [roleRev, setRoleRev] = useState(0);
  const [colorFor, setColorFor] = useState<string | null>(null);
  const sortedGroups = useMemo(() => sortGroupsByRank(groups), [groups]);
  const rankOf = useMemo(() => new Map(sortedGroups.map((g, i) => [g.id, i])), [sortedGroups]);

  const sections = useMemo<Section[]>(() => {
    const sorted = sortedGroups;
    const rank = rankOf;

    // Each person is listed once, under their most important role.
    const buckets = new Map<number | 'none', Section>();
    const people = clients.filter((c) => !isBot(c, botNames));
    const bots = clients.filter((c) => isBot(c, botNames));
    for (const client of people) {
      // The list is highest rank first, so index 0 is the most important group.
      const best = client.groupIds
        .filter((id) => rank.has(id))
        .sort((a, b) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity))[0];
      const group = sorted.find((g) => g.id === best);
      const key = group ? group.id : 'none';
      if (!buckets.has(key)) {
        buckets.set(key, { key: String(key), title: group ? group.name : t('online'), members: [] });
      }
      const override = group ? getRoleColorOverride(group.name) : undefined;
      buckets.get(key)!.members.push({ client, color: override ?? roleColor(group, sorted) });
    }

    const list = [...buckets.entries()]
      .sort(([a], [b]) => {
        if (a === 'none') return 1;
        if (b === 'none') return -1;
        return (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity);
      })
      .map(([, s]) => s);
    for (const s of list) s.members.sort((a, b) => a.client.nickname.localeCompare(b.client.nickname));
    // Bots go in their own section at the bottom.
    if (bots.length > 0) {
      list.push({
        key: 'bots',
        title: t('botsLabel'),
        members: bots
          .sort((a, b) => a.nickname.localeCompare(b.nickname))
          .map((client) => ({ client })),
      });
    }
    return list;
  }, [clients, groups, botNames, t, roleRev, sortedGroups, rankOf]);

  const channelName = (id: number) => channels.find((c) => c.id === id)?.name ?? '';
  const myChannel = clients.find((c) => c.isSelf)?.channelId;
  const openClient = open?.client;

  return (
    <aside className={`members${className ? ` ${className}` : ''}`} aria-label={t('members')}>
      {sections.map((s) => (
        <section key={s.key}>
          <h4
            onContextMenu={(e) => {
              const group = groups.find((g) => g.name === s.title);
              if (!group) return;
              e.preventDefault();
              setColorFor(group.name);
            }}
          >
            {s.title} <span>{s.members.length}</span>
          </h4>
          <ul>
            {s.members.map(({ client: c, color }) => (
              <li key={c.id} className={c.away ? 'away' : ''}>
                <button
                  type="button"
                  className="member-row"
                  aria-haspopup="dialog"
                  onClick={(e) => setOpen({ client: c, anchor: e.currentTarget.getBoundingClientRect() })}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setOpen({ client: c, anchor: e.currentTarget.getBoundingClientRect() });
                  }}
                >
                  <ClientAvatar clientId={c.id} name={c.nickname} size={32} talking={c.talking} dim={c.away} />
                  <span className="m-main">
                    <span className="m-name" style={color ? { color } : undefined}>
                      {c.nickname}
                    </span>
                    {(() => {
                      const roles = sortedGroups.filter((g) => c.groupIds.includes(g.id));
                      if (roles.length === 0) return null;
                      return (
                        <span className="rank-badges" title={roles.map((g) => g.name).join('، ')}>
                          {roles.slice(0, 3).map((g) => (
                            <i key={g.id} style={{ background: roleColor(g, sortedGroups) }}>
                              {g.iconId && groupIcons[g.iconId] ? <img src={groupIcons[g.iconId]} alt="" /> : g.name.charAt(0).toUpperCase()}
                            </i>
                          ))}
                          {roles.length > 3 && <i className="more">+{roles.length - 3}</i>}
                        </span>
                      );
                    })()}
                    {c.inputMuted && <MicOff size={14} aria-label={t('mute')} />}
                    {c.outputMuted && <Headphones size={14} aria-label={t('deafen')} />}
                    {c.away && <MoonStar size={14} aria-label={t('away')} />}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {colorFor && (
        <RoleColorPicker
          roleName={colorFor}
          onClose={() => setColorFor(null)}
          onChanged={() => setRoleRev((n) => n + 1)}
        />
      )}

      {open && openClient && createPortal(
        <ProfileCard
          client={openClient}
          groups={groups}
          groupIcons={groupIcons}
          channelName={channelName(openClient.channelId)}
          isBot={isBot(openClient, botNames)}
          onToggleBot={openClient.isQuery ? undefined : () => toggleBot(openClient.nickname)}
          sameChannel={myChannel !== undefined && myChannel === openClient.channelId}
          lastPrivate={privateMessages?.[openClient.id]?.at(-1)?.text}
          anchor={open.anchor}
          onMessage={
            onMessage
              ? () => {
                  onMessage(openClient.id);
                  setOpen(null);
                }
              : undefined
          }
          onJoin={
            onJoinChannel
              ? () => {
                  onJoinChannel(openClient.channelId);
                  setOpen(null);
                }
              : undefined
          }
          onClose={() => setOpen(null)}
        />,
        document.body,
      )}
    </aside>
  );
}

// Local colours for roles: TeamSpeak does not store colours, so they stay on this device.
const ROLE_SWATCHES = ['#f87171', '#fb923c', '#fbbf24', '#34d399', '#22d3ee', '#60a5fa', '#a78bfa', '#f472b6'];

function RoleColorPicker({ roleName, onClose, onChanged }: { roleName: string; onClose: () => void; onChanged: () => void }) {
  const { t } = useSettings();
  const current = getRoleColorOverride(roleName);
  const pick = (color: string | null) => {
    setRoleColorOverride(roleName, color);
    onChanged();
    onClose();
  };
  return (
    <Modal glass title={`${t('roleColor')}: ${roleName}`} onClose={onClose} footer={
      <button type="button" className="btn ghost" onClick={() => pick(null)}>{t('resetColor')}</button>
    }>
      <div className="swatch-row">
        {ROLE_SWATCHES.map((c) => (
          <button
            key={c}
            type="button"
            className={`swatch${current === c ? ' on' : ''}`}
            style={{ background: c }}
            aria-label={c}
            onClick={() => pick(c)}
          />
        ))}
      </div>
    </Modal>
  );
}
