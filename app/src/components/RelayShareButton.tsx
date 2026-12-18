import { MonitorUp, Square } from 'lucide-react';
import { useSettings } from '../settings';
import { startShare, stopShare, useScreenShare } from '../lib/screenshare-store';

/**
 * The share button on servers that have no screen share of their own (TeamSpeak 3 and 5).
 * The picture goes from person to person; the relay in Settings only carries the setup messages.
 * People on a normal TeamSpeak client never see anything, because the relay is outside the server.
 */
export function RelayShareButton({ roomKey, signalUrl }: { roomKey: string | null; signalUrl: string }) {
  const { t } = useSettings();
  const share = useScreenShare();
  const on = share.mode === 'sharing' || share.mode === 'starting';

  if (!roomKey) {
    return (
      <button
        type="button"
        className="icon-btn"
        title={t('sharePickChannel')}
        aria-label={t('sharePickChannel')}
        disabled
      >
        <MonitorUp size={18} />
      </button>
    );
  }

  if (on) {
    return (
      <button
        type="button"
        className="icon-btn ss-stop-btn"
        title={t('shareStop')}
        aria-label={t('shareStop')}
        onClick={stopShare}
      >
        <Square size={15} />
      </button>
    );
  }

  return (
    <button
      type="button"
      className="icon-btn"
      title={t('shareScreen')}
      aria-label={t('shareScreen')}
      onClick={() => void startShare(roomKey, signalUrl)}
    >
      <MonitorUp size={18} />
    </button>
  );
}
