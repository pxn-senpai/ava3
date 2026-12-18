// Ready-made profile backgrounds. A custom picture is stored as a data URL instead.
import type { Profile } from './profile';

export const BANNER_PRESETS: { id: string; css: string }[] = [
  { id: 'p0', css: 'linear-gradient(130deg,#7c8cff,#9d7cff 55%,#3ee0b0)' },
  { id: 'p1', css: 'linear-gradient(130deg,#ff7a7a,#f5b84d)' },
  { id: 'p2', css: 'linear-gradient(130deg,#1d2b4f,#3a2a66,#7c3aed)' },
  { id: 'p3', css: 'linear-gradient(130deg,#0f5132,#38d39a)' },
  { id: 'p4', css: 'linear-gradient(130deg,#4fc3f7,#2a8fd6)' },
  { id: 'p5', css: 'linear-gradient(130deg,#2b2d3a,#14151d)' },
  { id: 'p6', css: 'linear-gradient(130deg,#c05b9a,#7d2f63)' },
];

/** CSS background for a profile banner, or undefined to keep the default colour. */
export function bannerCss(banner: Profile['banner']): string | undefined {
  if (!banner) return undefined;
  if (banner.startsWith('data:')) return `url("${banner}") center / cover no-repeat`;
  return BANNER_PRESETS.find((b) => b.id === banner)?.css;
}
