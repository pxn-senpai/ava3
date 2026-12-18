// Every theme keeps text readable: WCAG contrast of the real CSS tokens, measured in the browser.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5199/';
const THEMES = ['dark', 'light', 'amoled', 'ocean', 'persian', 'aurora', 'sakura', 'forest', 'sunset', 'cyber',
  'paper', 'lavender', 'mint', 'peach', 'mono', 'ruby', 'volt', 'terminal', 'ember', 'royal'];
const browser = await chromium.launch();
const p = await (await browser.newContext()).newPage();
await p.goto(BASE);
await p.waitForTimeout(800);
const rows = await p.evaluate((themes) => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const rgb = (c) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2]]; };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const cr = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  return themes.map((t) => {
    document.documentElement.dataset.theme = t;
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => rgb(cs.getPropertyValue(n).trim());
    const bgs = ['--bg-chat', '--bg-pane', '--bg-input', '--bg-panel', '--bg-rail'].map(v);
    const worst = (n) => Math.min(...bgs.map((b) => cr(v(n), b)));
    const chat = v('--bg-chat');
    return { t, text: worst('--text'), muted: worst('--text-muted'), faint: worst('--text-faint'),
      btn: cr(v('--accent-text'), v('--accent')), accent: Math.min(cr(v('--accent'), bgs[0]), cr(v('--accent'), bgs[1])),
      good: cr(v('--good'), chat), warn: cr(v('--warn'), chat), bad: cr(v('--bad'), chat) };
  });
}, THEMES);
let ok = true;
for (const r of rows) {
  const bad = [];
  if (r.text < 7) bad.push('text'); if (r.muted < 4.5) bad.push('muted'); if (r.faint < 3) bad.push('faint');
  if (r.btn < 4.5) bad.push('button'); if (r.accent < 3) bad.push('accent');
  if (r.good < 3) bad.push('good'); if (r.warn < 3) bad.push('warn'); if (r.bad < 3) bad.push('bad');
  console.log(`${bad.length ? 'FAIL' : 'PASS'}  ${r.t.padEnd(9)} text ${r.text.toFixed(1)} muted ${r.muted.toFixed(1)} faint ${r.faint.toFixed(1)} button ${r.btn.toFixed(1)} ${bad.join(',')}`);
  if (bad.length) ok = false;
}
await browser.close();
process.exit(ok ? 0 : 1);
