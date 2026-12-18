import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { VolumeX } from 'lucide-react';
import { useSettings } from '../settings';
import { ClientAvatar } from './ClientAvatar';

interface Props {
  clientId: number;
  nickname: string;
  volume: number; // 1 is normal, 2 is double
  muted: boolean;
  /** Where the member row is on screen; the card opens next to it. */
  anchor: DOMRect;
  onChange: (next: { volume: number; muted: boolean }) => void;
  onClose: () => void;
}

const WIDTH = 260;
const GAP = 10;
const EDGE = 8;

/** Per-person volume card: only this computer hears the change. Opens next to a row in the tree. */
export function ClientVolume({ clientId, nickname, volume, muted, anchor, onChange, onClose }: Props) {
  const { t } = useSettings();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const height = ref.current?.offsetHeight ?? 240;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = anchor.right + GAP;
    if (left + WIDTH > vw - EDGE) left = anchor.left - WIDTH - GAP;
    left = Math.max(EDGE, Math.min(left, vw - WIDTH - EDGE));
    const top = Math.max(EDGE, Math.min(anchor.top, vh - height - EDGE));
    setPos({ left, top });
  }, [anchor]);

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

  const percent = Math.round(volume * 100);

  return (
    <div
      className="vol-card"
      role="dialog"
      aria-label={t('volTitle')}
      ref={ref}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, visibility: pos ? 'visible' : 'hidden' }}
    >
      <div className="vol-head">
        <ClientAvatar clientId={clientId} name={nickname} size={34} />
        <div>
          <b>{nickname}</b>
          <small>{t('volOnlyYou')}</small>
        </div>
      </div>

      <div className="vol-label">
        <span>{t('volLevel')}</span>
        <strong>{muted ? t('volMuted') : `${percent}%`}</strong>
      </div>
      <input
        type="range"
        className="vol-range"
        min={0}
        max={200}
        step={5}
        value={percent}
        disabled={muted}
        aria-label={t('volLevel')}
        onChange={(e) => onChange({ volume: Number(e.target.value) / 100, muted })}
      />
      <div className="vol-scale">
        <span>0</span>
        <span>100</span>
        <span>200</span>
      </div>

      <div className="vol-row">
        <span>
          <VolumeX size={14} /> {t('volMuteForMe')}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={muted}
          className={`vol-switch${muted ? ' on' : ''}`}
          onClick={() => onChange({ volume, muted: !muted })}
        />
      </div>

      <button type="button" className="vol-reset" onClick={() => onChange({ volume: 1, muted: false })}>
        {t('volReset')}
      </button>
      <p className="vol-note">{t('volNote')}</p>
    </div>
  );
}
