import type { CSSProperties } from 'react';
import { useSettings } from '../settings';
import type { ThemeSetting } from '../settings';
import type { Key } from '../i18n';

const BASIC: ThemeSetting[] = ['dark', 'light', 'system', 'amoled'];
const COLORFUL: ThemeSetting[] = ['ocean', 'persian', 'aurora', 'sakura', 'forest', 'sunset', 'cyber',
  'paper', 'lavender', 'mint', 'peach', 'mono', 'ruby', 'volt', 'terminal', 'ember', 'royal', 'glass', 'liquid',
];

/** The two colors of each theme's diamond: left half and right half. */
const SWATCH: Record<ThemeSetting, [string, string]> = {
  dark: ['#0f1117', '#1d212b'],
  light: ['#e3e6ee', '#ffffff'],
  system: ['#e3e6ee', '#1d212b'],
  amoled: ['#000000', '#000000'],
  ocean: ['#071a24', '#0e2a3a'],
  persian: ['#082033', '#2fc4b2'],
  aurora: ['#0a1530', '#7cf0c0'],
  sakura: ['#f6dce6', '#d6457e'],
  forest: ['#0a1e16', '#8fd694'],
  sunset: ['#2a1640', '#ffb36b'],
  cyber: ['#03040b', '#22f0ff'],
  paper: ['#e9e0cf', '#b5502d'],
  lavender: ['#e4dcf5', '#6d3fd1'],
  mint: ['#d6efe4', '#08805a'],
  peach: ['#fbdcc8', '#cc3f23'],
  mono: ['#ffffff', '#111111'],
  ruby: ['#1a0a10', '#f0527f'],
  volt: ['#0c0d0b', '#c6f432'],
  terminal: ['#000000', '#35f06a'],
  ember: ['#120d0a', '#ff8a2b'],
  royal: ['#0a0a1f', '#8f9bff'],
  glass: ['#1c1d22', '#e6e7ec'],
  liquid: ['#d9dbe2', '#ffffff'],
};

const LABEL: Record<ThemeSetting, Key> = {
  dark: 'themeDark',
  light: 'themeLight',
  system: 'themeSystem',
  amoled: 'themeAmoled',
  ocean: 'themeOcean',
  persian: 'themePersian',
  aurora: 'themeAurora',
  sakura: 'themeSakura',
  forest: 'themeForest',
  sunset: 'themeSunset',
  cyber: 'themeCyber',
  paper: 'themePaper',
  lavender: 'themeLavender',
  mint: 'themeMint',
  peach: 'themePeach',
  mono: 'themeMono',
  ruby: 'themeRuby',
  volt: 'themeVolt',
  terminal: 'themeTerminal',
  ember: 'themeEmber',
  glass: 'themeGlass',
  liquid: 'themeLiquid',
  royal: 'themeRoyal',
};

/** Theme picker: grouped diamond swatches, the active theme marked, and a reset. */
export function ThemeGrid() {
  const { t, theme, setTheme } = useSettings();

  const item = (id: ThemeSetting) => {
    const [a, b] = SWATCH[id];
    const on = theme === id;
    return (
      <button
        key={id}
        type="button"
        role="radio"
        aria-checked={on}
        className={`theme-item${on ? ' on' : ''}`}
        onClick={() => setTheme(id)}
      >
        <span className="theme-sw" style={{ '--a': a, '--b': b } as CSSProperties} />
        <span className="theme-name">{t(LABEL[id])}</span>
      </button>
    );
  };

  return (
    <div className="theme-grid">
      <div role="radiogroup" aria-label={t('theme')}>
        <div className="theme-group">{t('themeGroupBasic')}</div>
        <div className="theme-row">{BASIC.map(item)}</div>
        <div className="theme-group">{t('themeGroupColorful')}</div>
        <div className="theme-row">{COLORFUL.map(item)}</div>
      </div>
      <div className="theme-foot">
        <span>
          {t('themeActive')}: <b>{t(LABEL[theme])}</b>
        </span>
        <button type="button" className="theme-reset" onClick={() => setTheme('dark')}>
          {t('themeReset')}
        </button>
      </div>
    </div>
  );
}
