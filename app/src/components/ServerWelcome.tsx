import { useState, type CSSProperties } from 'react';
import { useSettings } from '../settings';

/**
 * Short welcome shown the first time we connect to a server. It fades out by itself;
 * resting the pointer on it pauses the fade, so the text can be read.
 */
export function ServerWelcome({ name, onDone }: { name: string; onDone: () => void }) {
  const { t } = useSettings();
  // Only the card pauses the fade, not the whole screen behind it.
  const [paused, setPaused] = useState(false);
  const initial = name.trim().charAt(0) || '?';
  return (
    <div
      className="welcome"
      data-paused={paused ? 'true' : undefined}
      role="status"
      aria-live="polite"
      onAnimationEnd={(e) => {
        // Only the fade-out of the card ends the welcome; other animations inside do not.
        if (e.target === e.currentTarget && e.animationName.startsWith('welcome-fade')) onDone();
      }}
    >
      <div className="welcome-glass" onPointerEnter={(e) => { if (e.pointerType === 'mouse') setPaused(true); }}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse') setPaused(false); }}>
        <div className="welcome-badge">{initial}</div>
        <p className="welcome-text">
          {t('welcomeLead')} <span className="welcome-name">{name}</span> {t('welcomeEnd')}
        </p>
        <div className="welcome-bar" style={{ '--welcome-ms': '3200ms' } as CSSProperties}>
          <i />
        </div>
      </div>
    </div>
  );
}
