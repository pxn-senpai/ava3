import { useEffect, useState } from 'react';
import { useSettings } from '../settings';
import { LIVE_CHANGED, loadLive, type LiveSlot } from '../lib/livewall';

/** Plays the live wallpaper behind the app for the current place. Pauses while the window is hidden. */
export function LiveWallpaper() {
  const { bgScope, bgSame, bgDim, bgBlur, bgServerDim, bgServerBlur } = useSettings();
  const slot: LiveSlot = bgScope === 'server' && !bgSame ? 'server' : 'home';
  const dim = slot === 'server' ? bgServerDim : bgDim;
  const blur = slot === 'server' ? bgServerBlur : bgBlur;
  const [src, setSrc] = useState<string | null>(null);

  // Reload when the stored video changes, and free the previous object URL.
  useEffect(() => {
    let url: string | null = null;
    let alive = true;
    const load = () => {
      void loadLive(slot).then((blob) => {
        if (!alive) return;
        // Free the previous video's URL on every reload, not just on unmount.
        if (url) URL.revokeObjectURL(url);
        url = blob ? URL.createObjectURL(blob) : null;
        setSrc(url);
      });
    };
    load();
    window.addEventListener(LIVE_CHANGED, load);
    return () => {
      alive = false;
      window.removeEventListener(LIVE_CHANGED, load);
      if (url) URL.revokeObjectURL(url);
    };
  }, [slot]);

  // The page reads these like the picture's own settings, and the glass surfaces go see-through.
  useEffect(() => {
    const el = document.documentElement;
    if (src) {
      el.classList.add('has-live');
      el.style.setProperty('--bg-dim', `${dim}%`);
      el.style.setProperty('--bg-blur', `${blur}px`);
    } else {
      el.classList.remove('has-live');
    }
    return () => el.classList.remove('has-live');
  }, [src, dim, blur]);

  // Pause while hidden, so a minimised window does not keep decoding video.
  useEffect(() => {
    const onVisibility = (video: HTMLVideoElement | null) => {
      if (!video) return;
      if (document.hidden) video.pause();
      else void video.play().catch(() => undefined);
    };
    const handler = () => onVisibility(document.querySelector<HTMLVideoElement>('video.bg-live'));
    document.addEventListener('visibilitychange', handler);
    return () => document.removeEventListener('visibilitychange', handler);
  }, []);

  if (!src) return null;
  return <video key={src} className="bg-live" src={src} autoPlay loop muted playsInline aria-hidden="true" />;
}
