import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, MessageCircle, MoreVertical, Plus, Search, Settings, Sparkles } from 'lucide-react';
import { getVersion } from '@tauri-apps/api/app';
import { useSettings } from '../settings';
import type { ServerConfig, ServerState } from '../types';
import { Avatar } from './Avatar';
import { CHANGELOG } from '../lib/changelog';
import { useWhatsNew } from '../lib/whatsNew';
import { WhatsNewDialog } from './WhatsNewDialog';
const ProfilePage = lazy(() => import('./ProfilePage').then(m => ({ default: m.ProfilePage })));
import { loadProfile } from '../lib/profile';
import { initial } from '../lib/util';

type Filter = 'all' | 'online' | 'offline';

interface Props {
  servers: ServerState[];
  onOpen: (id: string) => void;
  onConnect: (server: ServerState) => void;
  onAdd: () => void;
  onEdit: (config: ServerConfig) => void;
  onRemove: (id: string) => void;
  nickname: string;
  onSettings: () => void;
  onRename: (name: string) => void;
  onOpenPrivate: () => void;
  pmUnread: number;
  /** Our own picture changed (undefined = removed). */
  onPictureChange: (picture?: string) => void;
}

/** Colour of the status ring and the status dot. */
function toneOf(status: ServerState['status']): string {
  if (status === 'connected') return '#38d39a';
  if (status === 'connecting') return '#6d8dff';
  if (status === 'error') return '#ff6b68';
  return '#f5b84d';
}

/** A stable gradient per server, so each icon keeps its colours. */
const GRADIENTS = [
  'linear-gradient(135deg,#6d8dff,#4f7cff)',
  'linear-gradient(135deg,#38d39a,#1fa67a)',
  'linear-gradient(135deg,#9b6bff,#6d8dff)',
  'linear-gradient(135deg,#f5b84d,#e0892b)',
  'linear-gradient(135deg,#ff6b68,#d9485a)',
  'linear-gradient(135deg,#4fc3f7,#2a8fd6)',
];

function gradientFor(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return GRADIENTS[h % GRADIENTS.length];
}

/** Shown once after the app is updated: the new version and what changed. */
function UpdateBanner() {
  const { t, lang } = useSettings();
  const [version, setVersion] = useState('');
  const [show, setShow] = useState(false);

  useEffect(() => {
    getVersion()
      .then((v) => {
        setVersion(v);
        let seen: string | null = null;
        try {
          seen = localStorage.getItem('hamseda.seenVersion');
        } catch {
          seen = null;
        }
        if (seen !== v) setShow(true);
      })
      .catch(() => setVersion(''));
  }, []);

  if (!show || !version) return null;
  const notes = CHANGELOG[version]?.[lang === 'fa' ? 'fa' : 'en'] ?? [];

  const dismiss = () => {
    try {
      localStorage.setItem('hamseda.seenVersion', version);
    } catch {
      /* storage blocked: the banner may show again next time */
    }
    setShow(false);
  };

  return (
    <section className="srv-welcome">
      <div className="srv-welcome-icon">
        <Sparkles size={22} />
      </div>
      <div className="srv-welcome-body">
        <h2>
          {t('updWelcome')} <span dir="ltr">{version}</span>
        </h2>
        {notes.length > 0 && (
          <ul>
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        )}
      </div>
      <button type="button" className="btn small primary" onClick={dismiss}>
        {t('updGot')}
      </button>
    </section>
  );
}

/** Home screen: the update notice, the list of saved servers and a link to your profile. */
export function ServerHome({
  servers,
  onOpen,
  onConnect,
  onAdd,
  onEdit,
  onRemove,
  nickname,
  onSettings,
  onRename,
  onOpenPrivate,
  pmUnread,
  onPictureChange,
}: Props) {
  const { t } = useSettings();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [page, setPage] = useState<'home' | 'profile'>('home');
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [confirmFor, setConfirmFor] = useState<string | null>(null);
  const whatsNew = useWhatsNew();
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  // The dialog marks the next-to-read items as new, so it keeps the value from before opening.
  const [seenAtOpen, setSeenAtOpen] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // The saved profile picture; read again each time we come back from the profile page.
  const picture = useMemo(() => loadProfile().picture, [page]);

  // Ctrl+K puts the cursor in the search box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // A click anywhere else closes the card menu.
  useEffect(() => {
    if (!menuFor) return;
    const close = () => {
      setMenuFor(null);
      setConfirmFor(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuFor]);

  const connectedCount = servers.filter((s) => s.status === 'connected').length;

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return servers.filter((s) => {
      if (filter === 'online' && s.status !== 'connected') return false;
      if (filter === 'offline' && s.status === 'connected') return false;
      if (!q) return true;
      return s.config.name.toLowerCase().includes(q) || s.config.address.toLowerCase().includes(q);
    });
  }, [servers, query, filter]);

  if (page === 'profile') {
    return (
      <Suspense fallback={null}>
      <ProfilePage
        nickname={nickname}
        onRename={onRename}
        onPictureChange={onPictureChange}
        onBack={() => setPage('home')}
        onSettings={onSettings}
      />
      </Suspense>
    );
  }

  const filters: { id: Filter; label: string }[] = [
    { id: 'all', label: t('srvAll') },
    { id: 'online', label: t('srvOnline') },
    { id: 'offline', label: t('srvOffline') },
  ];

  return (
    <main className="srv-home">
      <UpdateBanner />
      {whatsNewOpen && (
        <WhatsNewDialog seen={seenAtOpen} onClose={() => setWhatsNewOpen(false)} />
      )}

      <header className="srv-top">
        <div className="srv-title">
          <button type="button" className="srv-profile-btn" onClick={() => setPage('profile')} aria-label={t('srvProfile')} title={t('srvProfile')}>
            <Avatar name={nickname} size={42} picture={picture} />
          </button>
          <div>
            <div className="srv-eyebrow">{t('srvMy')}</div>
            <h1>
              {servers.length} {t('srvServers')}
            </h1>
            <div className="srv-sub">
              {connectedCount} {t('srvConnectedCount')}
            </div>
          </div>
          <div className="srv-title-actions">
            <button
              type="button"
              className="srv-icon-btn"
              onClick={() => {
                setSeenAtOpen(whatsNew.seen);
                whatsNew.markSeen();
                setWhatsNewOpen(true);
              }}
              aria-label={t('whatsNew')}
              title={t('whatsNew')}
            >
              <Bell size={17} />
              {whatsNew.unread > 0 && <span className="srv-icon-badge">{whatsNew.unread}</span>}
            </button>
            <button type="button" className="srv-icon-btn" onClick={onOpenPrivate} aria-label={t('privateChats')} title={t('privateChats')}>
              <MessageCircle size={17} />
              {pmUnread > 0 && <span className="srv-icon-badge">{pmUnread}</span>}
            </button>
            <button type="button" className="srv-icon-btn" onClick={onSettings} aria-label={t('settings')} title={t('settings')}>
              <Settings size={17} />
            </button>
            <button type="button" className="srv-add-btn" onClick={onAdd}>
              <Plus size={16} /> {t('addServer')}
            </button>
          </div>
        </div>

        <div className="srv-tools">
          <label className="srv-search">
            <Search size={15} />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('srvSearch')}
              aria-label={t('srvSearch')}
            />
            <kbd dir="ltr">Ctrl K</kbd>
          </label>
          <div
            className="srv-seg"
            data-seg=""
            style={{
              ['--seg-count' as string]: filters.length,
              ['--seg-index' as string]: Math.max(0, filters.findIndex((f) => f.id === filter)),
            }}
            role="radiogroup"
            aria-label={t('srvMy')}
          >
            {filters.map((f) => (
              <button
                key={f.id}
                type="button"
                role="radio"
                aria-checked={filter === f.id}
                className={filter === f.id ? 'on' : ''}
                onClick={() => setFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="srv-grid">
        {shown.map((s) => {
          const tone = toneOf(s.status);
          const open = menuFor === s.config.id;
          // A blank name falls back to the address, so the card is never empty.
          const label = s.config.name.trim() || s.config.address;
          return (
            <div
              key={s.config.id}
              className="srv-card"
              style={{ ['--c' as string]: tone, ['--grad' as string]: gradientFor(s.config.id) }}
            >
              <button
                type="button"
                className="srv-more"
                aria-label={t('srvMenu')}
                aria-expanded={open}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmFor(null);
                  setMenuFor(open ? null : s.config.id);
                }}
              >
                <MoreVertical size={14} />
              </button>
              {open && (
                <ul className="srv-menu" role="menu" onMouseDown={(e) => e.stopPropagation()}>
                  <li role="none">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuFor(null);
                        onEdit(s.config);
                      }}
                    >
                      {t('srvEdit')}
                    </button>
                  </li>
                  <li role="none">
                    <button
                      type="button"
                      role="menuitem"
                      className="danger"
                      onClick={() => {
                        if (confirmFor !== s.config.id) {
                          setConfirmFor(s.config.id);
                          return;
                        }
                        setMenuFor(null);
                        setConfirmFor(null);
                        onRemove(s.config.id);
                      }}
                    >
                      {confirmFor === s.config.id ? t('srvRemoveConfirm') : t('srvRemove')}
                    </button>
                  </li>
                </ul>
              )}

              <div className="srv-avatar-wrap">
                <div className="srv-avatar">{initial(label)}</div>
                <span className="srv-dot" />
              </div>
              <div className="srv-name" title={label}>
                {label}
              </div>
              <span className="srv-status">
                <i />
                {s.status === 'connected'
                  ? t('srvStateOn')
                  : s.status === 'connecting'
                    ? t('srvStateWait')
                    : s.status === 'error'
                      ? t('srvStateErr')
                      : t('srvStateOff')}
              </span>
              {s.status === 'connected' && (
                <button type="button" className="srv-btn enter" onClick={() => onOpen(s.config.id)}>
                  {t('srvEnter')}
                </button>
              )}
              {s.status === 'connecting' && (
                <button type="button" className="srv-btn" disabled>
                  {t('connecting')}
                </button>
              )}
              {s.status === 'disconnected' && (
                <button
                  type="button"
                  className="srv-btn primary"
                  onClick={() => {
                    onConnect(s);
                    onOpen(s.config.id);
                  }}
                >
                  {t('connect')}
                </button>
              )}
              {s.status === 'error' && (
                <button
                  type="button"
                  className="srv-btn"
                  onClick={() => {
                    onConnect(s);
                    onOpen(s.config.id);
                  }}
                >
                  {t('reconnect')}
                </button>
              )}
            </div>
          );
        })}

        {shown.length === 0 && servers.length > 0 && <p className="srv-none">{t('srvNone')}</p>}

        {servers.length === 0 && (
          <section className="srv-empty">
            <div className="srv-empty-icon">
              <Plus size={26} />
            </div>
            <h2>{t('srvEmptyTitle')}</h2>
            <p>{t('srvEmptyText')}</p>
            <button type="button" className="srv-add-btn" onClick={onAdd}>
              <Plus size={16} /> {t('addServer')}
            </button>
          </section>
        )}

        {servers.length > 0 && (
        <button type="button" className="srv-card srv-add-card" onClick={onAdd}>
          <span className="srv-plus">
            <Plus size={22} />
          </span>
          <span>{t('srvAddNew')}</span>
        </button>
        )}
      </div>
    </main>
  );
}