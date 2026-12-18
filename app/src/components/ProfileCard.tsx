import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Bot, Headphones, Hash, MessageCircle, MicOff, MoonStar, Volume2 } from 'lucide-react';
import { useSettings } from '../settings';
import { avatarColor } from '../lib/util';
import type { Client, Group } from '../types';
import { roleColor, sortGroupsByRank } from '../lib/util';
import { ClientAvatar } from './ClientAvatar';
import { loadProfile } from '../lib/profile';
import { bannerCss } from '../lib/banners';

interface Props {
  client: Client;
  /** All server groups of this server (names and order). */
  groups: Group[];
  /** Server group icons by icon id (data URLs). */
  groupIcons?: Record<number, string>;
  channelName: string;
  isBot: boolean;
  /** The person is in the channel we are in. */
  sameChannel: boolean;
  /** Text of the last private message with them, if any. */
  lastPrivate?: string;
  /** Where the member row is on screen; the card opens next to it. */
  anchor: DOMRect;
  onMessage?: () => void;
  onJoin?: () => void;
  /** Marks or unmarks this person as a music bot. */
  onToggleBot?: () => void;
  onClose: () => void;
}

const WIDTH = 300;

/** A stable number for a person, from their TeamSpeak identity (the same on every server).
 *  Clients without an identity (for example ServerQuery) show their session id instead. */
export function userNumber(client: Client): string {
  // The key is the TeamSpeak uid written as letters a-p (two letters per byte).
  const key = client.avatarKey ?? '';
  if (!/^[a-p]{10,}$/.test(key)) return String(client.id);
  let n = 0n;
  for (let i = 0; i + 1 < key.length && i < 10; i += 2) {
    n = n * 256n + BigInt((key.charCodeAt(i) - 97) * 16 + (key.charCodeAt(i + 1) - 97));
  }
  return (n % 10_000_000_000n).toString().padStart(10, '0');
}

const GAP = 10;
const EDGE = 8;

/** The user panel: a card with a person's status, channel, last private message and actions. */
export function ProfileCard({
  client,
  groups,
  groupIcons = {},
  channelName,
  isBot,
  sameChannel,
  lastPrivate,
  anchor,
  onMessage,
  onJoin,
  onToggleBot,
  onClose,
}: Props) {
  const { t } = useSettings();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  // Open to the side of the row that has room, then keep the card inside the window.
  useLayoutEffect(() => {
    const height = ref.current?.offsetHeight ?? 320;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = anchor.right + GAP;
    if (left + WIDTH > vw - EDGE) left = anchor.left - WIDTH - GAP;
    left = Math.max(EDGE, Math.min(left, vw - WIDTH - EDGE));
    const top = Math.max(EDGE, Math.min(anchor.top, vh - height - EDGE));
    setPos({ left, top });
  }, [anchor]);

  // Close on Escape, on a click outside, or when the window resizes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  const status = client.away ? 'away' : 'online';
  const isSelf = client.isSelf;

  const sortedGroups = sortGroupsByRank(groups);
  const roles = sortedGroups.filter((g) => client.groupIds.includes(g.id));

  return (
    <div
      className="profile-card"
      role="dialog"
      aria-label={client.nickname}
      ref={ref}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, visibility: pos ? 'visible' : 'hidden' }}
    >
      <div
        className="profile-banner"
        style={{
          background:
            (isSelf && bannerCss(loadProfile().banner)) ||
            `linear-gradient(135deg, ${avatarColor(client.nickname)}, var(--accent))`,
        }}
      />
      <div className="profile-avatar">
        <ClientAvatar clientId={client.id} name={client.nickname} size={68} talking={client.talking} dim={client.away} />
        <span className={`profile-status ${status}`} aria-label={t(status === 'away' ? 'away' : 'online')} />
      </div>

      <div className="profile-body">
        <h3 className="profile-name">
          <span>{client.nickname}</span>
          {isSelf && <span className="badge">{t('profileYou')}</span>}
          {isBot && (
            <span className="badge bot">
              <Bot size={12} /> {t('profileBot')}
            </span>
          )}
        </h3>

        {roles.length > 0 && (
          <div className="profile-roles">
            <small className="profile-roles-title">{t('ranks')}</small>
            {roles.map((g) => (
              <span key={g.id} className="role-chip">
                {g.iconId && groupIcons[g.iconId] ? (
                  <img className="role-icon" src={groupIcons[g.iconId]} alt="" />
                ) : (
                  <i style={{ background: roleColor(g, sortedGroups) }} />
                )}
                {g.name}
              </span>
            ))}
          </div>
        )}

        {(client.inputMuted || client.outputMuted || client.away) && (
          <div className="profile-chips">
            {client.inputMuted && (
              <span className="chip bad">
                <MicOff size={13} /> {t('mute')}
              </span>
            )}
            {client.outputMuted && (
              <span className="chip bad">
                <Headphones size={13} /> {t('deafen')}
              </span>
            )}
            {client.away && (
              <span className="chip warn">
                <MoonStar size={13} /> {t('away')}
              </span>
            )}
          </div>
        )}

        {client.awayMessage && <p className="profile-quote">{client.awayMessage}</p>}

        <div className="profile-fields">
          <div className="profile-field">
            <span className="profile-label">{t('profileChannel')}</span>
            <span className="profile-value">
              <Volume2 size={14} />
              {channelName || '—'}
              {sameChannel && !isSelf && <span className="chip good">{t('inYourChannel')}</span>}
            </span>
          </div>
          <div className="profile-field">
            <span className="profile-label">ID</span>
            <span className="profile-value">
              <Hash size={14} />
              {userNumber(client)}
            </span>
          </div>
        </div>

        {lastPrivate && (
          <div className="profile-field">
            <span className="profile-label">{t('lastPrivate')}</span>
            <p className="profile-quote">{lastPrivate}</p>
          </div>
        )}

        <div className="profile-actions">
          {!isSelf && onMessage && (
            <button type="button" className="btn primary small" onClick={onMessage}>
              <MessageCircle size={14} /> {t('sendPrivate')}
            </button>
          )}
          {!isSelf && !sameChannel && onJoin && (
            <button type="button" className="btn small" onClick={onJoin}>
              {t('goToChannel')}
            </button>
          )}
          {!isSelf && onToggleBot && (
            <button type="button" className="btn small" onClick={onToggleBot}>
              <Bot size={14} /> {isBot ? t('unmarkBot') : t('markBot')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

