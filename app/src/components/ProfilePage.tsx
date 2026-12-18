import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ImagePlus, Settings, X } from 'lucide-react';
import { useSettings } from '../settings';
import type { UserStatus } from '../settings';
import { Avatar } from './Avatar';
import { loadProfile, saveProfile, readPicture, readBanner } from '../lib/profile';
import { BANNER_PRESETS, bannerCss } from '../lib/banners';
import { avatarColor } from '../lib/util';
import type { Profile } from '../lib/profile';

/** Full profile page: banner, picture, name, bio, user ID and status. */
export function ProfilePage({
  nickname,
  onRename,
  onPictureChange,
  onBack,
  onSettings,
}: {
  nickname: string;
  onRename: (name: string) => void;
  onPictureChange: (picture?: string) => void;
  onBack: () => void;
  onSettings: () => void;
}) {
  const { t, status, setStatus } = useSettings();
  const [profile, setProfile] = useState<Profile>(() => loadProfile());
  // The name shown on this page; a rename applies here at once (the servers use it on the next connect).
  const [displayName, setDisplayName] = useState(nickname);
  const [draftName, setDraftName] = useState(nickname);
  const [picError, setPicError] = useState(false);
  const [bannerError, setBannerError] = useState(false);
  const [copied, setCopied] = useState(false);
  const [tab, setTab] = useState<'profile' | 'settings'>('profile');
  const fileRef = useRef<HTMLInputElement>(null);
  const bannerRef = useRef<HTMLInputElement>(null);
  const bioLeft = 160 - profile.bio.length;

  // The saved name comes from the parent; keep the page in step with it.
  useEffect(() => {
    setDisplayName(nickname);
    setDraftName(nickname);
  }, [nickname]);

  const updateProfile = (next: Profile) => {
    setProfile(next);
    saveProfile(next);
  };

  const pickPicture = async (file: File | undefined) => {
    if (!file) return;
    try {
      const picture = await readPicture(file);
      setPicError(false);
      updateProfile({ ...profile, picture });
      onPictureChange(picture);
    } catch {
      setPicError(true);
    }
  };

  const removePicture = () => {
    updateProfile({ ...profile, picture: undefined });
    onPictureChange(undefined);
  };

  const pickBanner = async (file: File | undefined) => {
    if (!file) return;
    try {
      const banner = await readBanner(file);
      setBannerError(false);
      updateProfile({ ...profile, banner });
    } catch {
      setBannerError(true);
    }
  };

  const saveName = () => {
    const name = draftName.trim();
    if (!name) {
      setDraftName(nickname);
      return;
    }
    if (name === displayName) return;
    onRename(name);
    setDisplayName(name);
    setDraftName(name);
  };

  const statuses: { id: UserStatus; label: string; desc: string; color: string }[] = [
    { id: 'online', label: t('statusOnline'), desc: t('statusDescOnline'), color: '#38d39a' },
    { id: 'idle', label: t('statusIdle'), desc: t('statusDescIdle'), color: '#f5b84d' },
    { id: 'dnd', label: t('statusDnd'), desc: t('statusDescDnd'), color: '#ff6b68' },
    { id: 'invisible', label: t('statusInvisible'), desc: t('statusDescInvisible'), color: '#9aa1b2' },
  ];
  const current = statuses.find((s) => s.id === status) ?? statuses[0];
  // The ID is the name in lower case, with spaces as dashes and no symbols.
  const profileId = displayName.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_-]/gu, '') || 'user';
  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(`ava://u/${profileId}`);
    } catch {
      /* clipboard blocked: the id stays visible */
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const bannerStyle =
    bannerCss(profile.banner) ?? `linear-gradient(135deg, ${avatarColor(displayName)}, var(--accent))`;

  const statusPicker = (
    <div className="srv-status-picker" role="radiogroup" aria-label={t('status')}>
      {statuses.map((s) => (
        <button
          key={s.id}
          type="button"
          role="radio"
          aria-checked={status === s.id}
          className={`srv-sp-item ${status === s.id ? 'on' : ''}`}
          onClick={() => setStatus(s.id)}
        >
          <span
            className="srv-sp-dot"
            style={{ background: s.color, boxShadow: `0 0 0 4px ${s.color}33` }}
          />
          <span className="srv-sp-text">
            <strong>{s.label}</strong>
            <small>{s.desc}</small>
          </span>
          <span className="srv-sp-check">✓</span>
        </button>
      ))}
    </div>
  );

  return (
    <main className="srv-home srv-page">
      <header className="srv-page-head">
        <button type="button" className="srv-back" onClick={onBack}>
          <ArrowRight size={16} /> {t('profileBack')}
        </button>
        <h1>{t('srvProfile')}</h1>
      </header>

      <section className="srv-profile-card">
        {/* Banner. One file input only, so the ref never points at a hidden copy. */}
        <div className="srv-profile-banner" style={{ background: bannerStyle }}>
          <div className="srv-profile-banner-actions">
            <button
              type="button"
              className="srv-tool"
              onClick={() => bannerRef.current?.click()}
            >
              <ImagePlus size={15} /> {t('bannerUpload')}
            </button>
            {profile.banner && (
              <button
                type="button"
                className="srv-tool"
                onClick={() => updateProfile({ ...profile, banner: undefined })}
              >
                <X size={15} /> {t('bannerRemove')}
              </button>
            )}
          </div>
          <input
            ref={bannerRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              pickBanner(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>

        {/* Picture, name and status */}
        <div className="srv-profile-hero">
          <button
            type="button"
            className="srv-profile-avatar"
            onClick={() => fileRef.current?.click()}
            aria-label={t('profChoosePicture')}
            title={t('profChoosePicture')}
          >
            <Avatar name={displayName} size={96} picture={profile.picture} />
            <span className="srv-profile-dot" style={{ background: current.color }} />
            <span className="srv-profile-avatar-overlay">
              <ImagePlus size={18} />
              <span>{t('profChoosePicture')}</span>
            </span>
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              pickPicture(e.target.files?.[0]);
              e.target.value = '';
            }}
          />

          <div className="srv-profile-identity">
            <div className="srv-profile-name-row">
              <strong>{displayName}</strong>
              <span className="srv-badge srv-badge-green">
                <span className="srv-dot-sm" style={{ background: current.color }} />
                {current.label}
              </span>
            </div>
          </div>
        </div>
        {picError && <small className="srv-field-error">{t('profPictureError')}</small>}

        {/* Tabs */}
        <div className="srv-profile-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'profile'}
            className={tab === 'profile' ? 'on' : ''}
            onClick={() => setTab('profile')}
          >
            {t('profTabProfile')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'settings'}
            className={tab === 'settings' ? 'on' : ''}
            onClick={() => setTab('settings')}
          >
            {t('profTabEdit')}
          </button>
        </div>

        <div className="srv-profile-content">
          {tab === 'profile' && (
            <div className="srv-tabpane">
              <div className="srv-profile-grid">
                <div className="srv-section">
                  <h3>
                    <span className="srv-ic">📌</span> {t('profAbout')}
                  </h3>
                  <p>{profile.bio.trim() !== '' ? profile.bio : t('profNoBio')}</p>
                </div>
                <div className="srv-section">
                  <h3>
                    <span className="srv-ic">🔗</span> {t('profId')}
                  </h3>
                  <div className="srv-idbox">
                    <span dir="ltr">ava://u/{profileId}</span>
                    <button type="button" onClick={copyId}>
                      {copied ? t('profCopied') : t('profCopy')}
                    </button>
                  </div>
                </div>
              </div>
              <div className="srv-section srv-profile-status-sec">
                <h3>
                  <span className="srv-ic">●</span> {t('status')}
                </h3>
                {statusPicker}
                <small className="srv-status-note">{t('statusLocalNote')}</small>
              </div>
            </div>
          )}

          {tab === 'settings' && (
            <div className="srv-tabpane srv-profile-form">
              <div className="srv-profile-row">
                <span className="srv-profile-label">{t('profPicture')}</span>
                <div className="srv-profile-tools">
                  <button type="button" className="srv-tool" onClick={() => fileRef.current?.click()}>
                    <ImagePlus size={15} /> {t('profChoosePicture')}
                  </button>
                  {profile.picture && (
                    <button type="button" className="srv-tool" onClick={removePicture}>
                      <X size={15} /> {t('profRemovePicture')}
                    </button>
                  )}
                </div>
              </div>

              <label className="srv-field">
                <span>{t('profName')}</span>
                <div className="srv-field-row">
                  <input
                    value={draftName}
                    maxLength={30}
                    onChange={(e) => setDraftName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') saveName();
                    }}
                  />
                  <button
                    type="button"
                    className="btn small primary"
                    onClick={saveName}
                    disabled={!draftName.trim() || draftName.trim() === displayName}
                  >
                    {t('save')}
                  </button>
                </div>
              </label>

              <label className="srv-field">
                <span>
                  {t('profBio')} <small>{bioLeft}</small>
                </span>
                <textarea
                  value={profile.bio}
                  maxLength={160}
                  rows={3}
                  onChange={(e) => updateProfile({ ...profile, bio: e.target.value })}
                />
              </label>

              <div className="srv-section">
                <h3>
                  <span className="srv-ic">🖼️</span> {t('bannerTitle')}
                </h3>
                <div className="srv-banner-preview" style={{ background: bannerStyle }} />
                <div className="srv-banner-grid" role="radiogroup" aria-label={t('bannerTitle')}>
                  {BANNER_PRESETS.map((b, i) => (
                    <button
                      key={b.id}
                      type="button"
                      role="radio"
                      aria-checked={profile.banner === b.id}
                      className={profile.banner === b.id ? 'on' : ''}
                      style={{ background: b.css }}
                      aria-label={`${t('bannerTitle')} ${i + 1}`}
                      onClick={() => updateProfile({ ...profile, banner: b.id })}
                    />
                  ))}
                  <button
                    type="button"
                    className="srv-banner-upload"
                    onClick={() => bannerRef.current?.click()}
                  >
                    <ImagePlus size={15} /> {t('bannerUpload')}
                  </button>
                </div>
                <small className="srv-banner-hint">{t('bannerHint')}</small>
                {profile.banner && (
                  <button
                    type="button"
                    className="srv-tool"
                    onClick={() => updateProfile({ ...profile, banner: undefined })}
                  >
                    <X size={15} /> {t('bannerRemove')}
                  </button>
                )}
                {bannerError && <small className="srv-field-error">{t('profBannerError')}</small>}
              </div>

              <div className="srv-profile-row">
                <button type="button" className="srv-tool" onClick={onSettings}>
                  <Settings size={15} /> {t('settings')}
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
