import { useEffect, useRef } from 'react';
import { Eye, X } from 'lucide-react';
import { useSettings } from '../settings';
import type { Key } from '../i18n';
import { isShareConfigured, stopShare, useScreenShare, watchShare } from '../lib/screenshare-store';

interface Props {
  /** `serverId#channelId` for the channel on screen, or null (private chat, no channel). */
  roomKey: string | null;
  /** Relay address from Settings. Empty means the relay is off. */
  signalUrl: string;
}

/** The screen share area above the chat: a watch bar when idle, the picture when sharing or watching. */
export function ScreenShareView({ roomKey, signalUrl }: Props) {
  const { t } = useSettings();
  const share = useScreenShare();
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (video.current) video.current.srcObject = share.stream;
  }, [share.stream]);

  const error = share.error ? (
    <div className="share-error" role="alert">
      <span>{t(`shareErr_${share.error}` as Key)}</span>
      <button type="button" className="share-x" onClick={stopShare} aria-label={t('shareDismiss')}>
        <X size={14} />
      </button>
    </div>
  ) : null;

  if (share.mode === 'idle') {
    if (!roomKey) return error;
    return (
      <>
        {error}
        <div className="share-bar">
          <span>{isShareConfigured(signalUrl) ? t('shareIdleHint') : t('shareErr_noServer')}</span>
          {isShareConfigured(signalUrl) && (
            <button type="button" className="share-watch" onClick={() => void watchShare(roomKey, signalUrl)}>
              <Eye size={16} />
              <span>{t('shareWatch')}</span>
            </button>
          )}
        </div>
      </>
    );
  }

  const sharing = share.mode === 'sharing';
  return (
    <>
      {error}
      <div className="share-stage">
        {share.stream ? (
          <video ref={video} className="share-video" autoPlay muted playsInline />
        ) : (
          <div className="share-waiting">
            {share.mode === 'starting' ? t('shareStarting') : t('shareWaiting')}
          </div>
        )}
        <div className="share-meta">
          <span>{sharing ? t('shareSharing') : t('shareWatching')}</span>
          {sharing && <span className="share-count">{`${share.viewers}/4 ${t('shareViewers')}`}</span>}
          <button type="button" className="share-stop" onClick={stopShare}>
            {sharing ? t('shareStop') : t('shareLeave')}
          </button>
        </div>
      </div>
    </>
  );
}
