import { useEffect, useRef, useState } from 'react';
import { Eye, MonitorUp, Radio, ScreenShare, Square, X } from 'lucide-react';
import { useSettings } from '../settings';
import type { GoLiveOptions, ShareQuality, Ts6ShareController } from '../lib/ts6share';

/** Points a <video> at a MediaStream; React cannot do this with a prop. */
function VideoStream({ stream, className }: { stream: MediaStream | null; className: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);
  return <video ref={ref} className={className} autoPlay playsInline muted={className.includes('self')} />;
}

const QUALITIES: ShareQuality[] = ['source', '1080', '720', '480'];

/**
 * The share button in the user panel, next to the microphone and headphones:
 * start sharing there, and while we stream it turns red and stops the stream.
 * `available` is false when this is not a TeamSpeak connection of the desktop app.
 * A server without screen share keeps the button, but disabled and silent.
 */
export function Ts6ShareButton({
  share,
  available = share.enabled,
}: {
  share: Ts6ShareController;
  available?: boolean;
}) {
  const { t } = useSettings();
  if (!available) return null;
  if (!share.enabled) {
    return (
      <button
        type="button"
        className="icon-btn"
        title={t('onlyTs6')}
        aria-label={t('onlyTs6')}
        disabled
      >
        <MonitorUp size={18} />
      </button>
    );
  }
  if (share.live) {
    return (
      <button
        type="button"
        className="icon-btn ss-stop-btn"
        title={t('shareStop')}
        aria-label={t('shareStop')}
        onClick={share.stop}
      >
        <Square size={15} />
        {share.viewers > 0 && <span className="ss-badge">{share.viewers}</span>}
      </button>
    );
  }
  return (
    <button
      type="button"
      className="icon-btn"
      title={t('shareScreen')}
      aria-label={t('shareScreen')}
      disabled={share.starting}
      onClick={() => share.setGoLive(true)}
    >
      <MonitorUp size={18} />
    </button>
  );
}

function GoLiveDialog({ share }: { share: Ts6ShareController }) {
  const { t } = useSettings();
  const [quality, setQuality] = useState<ShareQuality>('source');
  const [fps, setFps] = useState<30 | 60>(60);
  const [audio, setAudio] = useState(true);
  const opts: GoLiveOptions = { quality, fps, audio };

  return (
    <div className="ss-backdrop" role="dialog" aria-modal="true" aria-label={t('ssGoLiveTitle')}>
      <div className="ss-modal">
        <header>
          <ScreenShare size={18} />
          <strong>{t('ssGoLiveTitle')}</strong>
          <button type="button" className="icon-btn" aria-label={t('close')} onClick={() => share.setGoLive(false)}>
            <X size={16} />
          </button>
        </header>

        <div className="ss-field">
          <span>{t('ssQuality')}</span>
          <div className="ss-seg">
            {QUALITIES.map((q) => (
              <button
                key={q}
                type="button"
                className={q === quality ? 'on' : ''}
                onClick={() => setQuality(q)}
              >
                {t(`ssQ_${q}` as 'ssQ_source')}
              </button>
            ))}
          </div>
        </div>

        <div className="ss-field">
          <span>{t('ssFps')}</span>
          <div className="ss-seg">
            {([30, 60] as const).map((value) => (
              <button
                key={value}
                type="button"
                className={value === fps ? 'on' : ''}
                onClick={() => setFps(value)}
              >
                {`${value} fps`}
              </button>
            ))}
          </div>
        </div>

        <label className="ss-check">
          <input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} />
          <span>{t('ssAudio')}</span>
        </label>

        <p className="ss-hint">{t('screenShareP2p')}</p>

        <footer>
          <button type="button" className="ss-ghost" onClick={() => share.setGoLive(false)}>
            {t('ssCancel')}
          </button>
          <button type="button" className="ss-primary" disabled={share.starting} onClick={() => void share.start(opts)}>
            {share.starting ? t('shareStarting') : t('ssStart')}
          </button>
        </footer>
      </div>
    </div>
  );
}

/** Everything above the chat: the go-live dialog, our own stage, and other people's streams. */
export function Ts6ShareStage({ share }: { share: Ts6ShareController }) {
  const { t } = useSettings();
  const watchingId = Object.keys(share.viewing)[0];
  const watching = watchingId ? share.viewing[watchingId] : null;
  const watchingShare = share.shares.find((s) => s.id === watchingId);

  const error = share.error ? (
    <div className="ss-error" role="alert">
      <span>
        {share.error === 'cancelled'
          ? t('shareErr_cancelled')
          : share.error === 'denied'
            ? t('streamDenied')
            : share.error === 'invalid'
              ? t('invalidStreamSignal')
              : share.error}
      </span>
      <button type="button" className="icon-btn" aria-label={t('shareDismiss')} onClick={share.dismissError}>
        <X size={14} />
      </button>
    </div>
  ) : null;

  if (!share.enabled) return null;

  return (
    <>
      {share.goLive && <GoLiveDialog share={share} />}
      {error}

      {share.live && (
        <div className="ss-stage">
          <div className="ss-frame self">
            {share.capture ? (
              <VideoStream stream={share.capture} className="ss-video self" />
            ) : (
              <div className="ss-waiting">{t('shareStarting')}</div>
            )}
          </div>
          <div className="ss-meta">
            <i className="ss-dot" />
            <strong>{t('ssLive')}</strong>
            <span className="ss-mut">{`${share.viewers} ${t('shareViewers')}`}</span>
            <button type="button" className="ss-end" onClick={share.stop}>
              {t('shareStop')}
            </button>
          </div>
        </div>
      )}

      {share.pending.map((request) => (
        <div className="ss-request" key={`${request.id}:${request.clientId}`}>
          <Eye size={16} />
          <span>
            <strong>{request.name}</strong> {t('wantsToWatch')}
          </span>
          <button type="button" className="ss-primary" onClick={() => void share.answerJoin(request, true)}>
            {t('allow')}
          </button>
          <button type="button" className="ss-ghost" onClick={() => void share.answerJoin(request, false)}>
            {t('decline')}
          </button>
        </div>
      ))}

      {watching && (
        <div className="ss-stage">
          <div className="ss-frame">
            <VideoStream stream={watching} className="ss-video" />
          </div>
          <div className="ss-meta">
            <Radio size={14} />
            <strong>{watchingShare?.name ?? t('ssWatching')}</strong>
            <button
              type="button"
              className="ss-end"
              onClick={() => (watchingShare ? share.unwatch(watchingShare) : undefined)}
            >
              {t('shareLeave')}
            </button>
          </div>
        </div>
      )}

      {!watching && share.shares.length > 0 && (
        <div className="ss-list">
          {share.shares.map((s) => (
            <div className="ss-row" key={s.id}>
              <ScreenShare size={16} />
              <span>
                <strong>{s.name}</strong>
                <span className="ss-mut"> · {t('ssSharing')}</span>
              </span>
              <button type="button" className="ss-watch" onClick={() => share.watch(s)}>
                <Eye size={15} />
                {t('watch')}
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
