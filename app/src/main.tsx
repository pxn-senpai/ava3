import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource/vazirmatn/400.css';
import '@fontsource/vazirmatn/600.css';
import '@fontsource/vazirmatn/700.css';
import '@fontsource/noto-sans-arabic/400.css';
import '@fontsource/noto-sans-arabic/600.css';
import '@fontsource/noto-naskh-arabic/400.css';
import '@fontsource/noto-naskh-arabic/600.css';
import './studio/studio.css';
import './styles/overlay.css';
import { SettingsProvider } from './settings';
import { Studio } from './studio/Studio';
import { OverlayView } from './components/OverlayView';

// Older builds saved settings under the old "hamseda." prefix. Move them once to "ava.".
for (let i = localStorage.length - 1; i >= 0; i -= 1) {
  const key = localStorage.key(i);
  if (!key || !key.startsWith('hamseda.')) continue;
  const value = localStorage.getItem(key);
  const next = `ava.${key.slice('hamseda.'.length)}`;
  if (value !== null && localStorage.getItem(next) === null) localStorage.setItem(next, value);
  localStorage.removeItem(key);
}

// The game overlay is a second window that loads this same page with ?overlay=1.
const isOverlay = new URLSearchParams(window.location.search).has('overlay');
if (isOverlay) document.documentElement.classList.add('is-overlay');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SettingsProvider>
      {isOverlay ? <OverlayView /> : <Studio />}
    </SettingsProvider>
  </StrictMode>,
);
