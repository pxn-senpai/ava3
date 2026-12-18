import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import 'glisse/styles.css';
import '@fontsource/vazirmatn/400.css';
import '@fontsource/vazirmatn/600.css';
import '@fontsource/noto-sans-arabic/400.css';
import '@fontsource/noto-sans-arabic/600.css';
import '@fontsource/noto-naskh-arabic/400.css';
import '@fontsource/noto-naskh-arabic/600.css';
import './styles/theme.css';
import './styles/layout.css';
import './styles/motion.css';
import './styles/background.css';
import './styles/appearance.css';
import './styles/whats-new.css';
import './styles/welcome.css';
import './styles/glass.css';
import './styles/home-glass.css';
import './styles/theme-diamonds.css';
import './styles/settings-glass.css';
import './styles/overlay.css';
import { SettingsProvider } from './settings';
import { LiveWallpaper } from './components/LiveWallpaper';
import { App } from './App';
import { OverlayView } from './components/OverlayView';

// The game overlay is a second window that loads this same page with ?overlay=1.
const isOverlay = new URLSearchParams(window.location.search).has('overlay');
if (isOverlay) document.documentElement.classList.add('is-overlay');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SettingsProvider>
      {isOverlay ? <OverlayView /> : <><LiveWallpaper /><App /></>}
    </SettingsProvider>
  </StrictMode>,
);

// Pause looping animations while the window is minimised or hidden (no visible change, saves GPU/CPU).
const syncHiddenClass = () => {
  document.documentElement.classList.toggle('app-hidden', document.hidden);
};
document.addEventListener('visibilitychange', syncHiddenClass);
syncHiddenClass();
