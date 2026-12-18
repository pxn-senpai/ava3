// Game overlay window: renders the channel list it is sent, stays transparent, and never shows the main app.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5199/';
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + detail}`); if (!ok) failed++; };

const browser = await chromium.launch();
const p = await (await browser.newContext({ viewport: { width: 300, height: 360 } })).newPage();
const errors = [];
p.on('pageerror', (e) => errors.push(e.message));
await p.goto(BASE + '?overlay=1');
await p.waitForTimeout(500);
check('overlay page marks the root for transparency', await p.evaluate(() => document.documentElement.classList.contains('is-overlay')));
check('main app is not rendered in the overlay window', (await p.locator('.srv-home').count()) === 0);
check('nothing shown before the list arrives', (await p.locator('.ov-card').count()) === 0);

const send = (detail) => p.evaluate((d) => window.dispatchEvent(new CustomEvent('overlay:state', { detail: d })), detail);
await send({ server: 'Gaming', channel: 'Lobby', people: [
  { id: 1, name: 'Pxn', talking: true, muted: false, self: true },
  { id: 2, name: 'Anna', talking: false, muted: true, self: false } ] });
await p.waitForTimeout(100);
check('channel name shown', (await p.locator('.ov-channel').innerText()) === 'Lobby');
check('count shown', (await p.locator('.ov-count').innerText()) === '2');
check('talking person marked', (await p.locator('.ov-row.talking').count()) === 1);
check('muted person has the mute icon', (await p.locator('.ov-muted').count()) === 1);
check('self is marked', (await p.locator('.ov-row.self').count()) === 1);

const many = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, name: 'u' + i, talking: false, muted: false, self: false }));
await send({ server: 'Gaming', channel: 'Big', people: many });
await p.waitForTimeout(100);
check('long lists are capped with a "+N" line', (await p.locator('.ov-row').count()) === 14 && (await p.locator('.ov-more').innerText()) === '+6');

await send({ server: 'Gaming', channel: '', people: [] });
await p.waitForTimeout(100);
check('offline text when not in a channel', (await p.locator('.ov-empty').count()) === 1 && (await p.locator('.ov-row').count()) === 0);

const bg = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
check('page background is transparent', bg === 'rgba(0, 0, 0, 0)', bg);
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
console.log(failed ? `\n${failed} failed` : '\nALL PASSED');
process.exit(failed ? 1 : 0);
