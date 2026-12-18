// Welcome card: shown on the first connection to a server, fades by itself, pauses on hover, not shown again.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5199/';
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const browser = await chromium.launch();
const ctx = await browser.newContext();
const p = await ctx.newPage();
p.on('pageerror', (e) => console.error('pageerror:', e.message));
await p.goto(BASE);
await p.evaluate(() => localStorage.clear());
await p.reload();
await p.waitForTimeout(1200);
await p.locator('button:has-text("افزودن سرور"), button:has-text("Add server")').first().click();
await p.waitForSelector('#connect-form');
const inputs = p.locator('#connect-form input');
for (let i = 0; i < await inputs.count(); i++) { const el = inputs.nth(i); if ((await el.inputValue()) === '') await el.fill('Demo'); }
await p.locator('button[type="submit"][form="connect-form"]').click();
await p.waitForSelector('.welcome', { timeout: 15000 });
const text = (await p.locator('.welcome-text').innerText()).replace(/\s+/g, ' ');
check('welcome card shows on first connection', true, `"${text}"`);
check('card names the server', text.includes('Demo'));
const flagged = await p.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('hamseda.welcomed.')));
check('first-time flag saved', flagged);
await p.waitForTimeout(800);
await p.hover('.welcome-glass');
await p.waitForTimeout(4800);
check('hovering pauses the fade', (await p.locator('.welcome').count()) === 1);
await p.mouse.move(5, 5);
await p.waitForSelector('.welcome', { state: 'detached', timeout: 8000 }).catch(() => {});
check('card goes away by itself after leaving the pointer', (await p.locator('.welcome').count()) === 0);
await p.waitForTimeout(300);
const noScroll = await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
check('no horizontal scroll on the page', noScroll);
const state = await ctx.storageState();
await ctx.close();
// Second visit with the same storage: the saved server connects again, the card must not come back.
const ctx2 = await browser.newContext({ storageState: state });
const p2 = await ctx2.newPage();
p2.on('pageerror', (e) => console.error('pageerror:', e.message));
await p2.goto(BASE);
await p2.waitForSelector('.srv-title-actions, .srv-avatar', { timeout: 30000 });
await p2.waitForTimeout(500);
const saved = await p2.locator('.srv-avatar').count();
check('saved server is listed after reload', saved >= 1, `avatars=${saved}`);
if (saved >= 1) {
  await p2.locator('.srv-avatar').first().click();
  await p2.waitForTimeout(6000);
  check('no card on a second connection', (await p2.locator('.welcome').count()) === 0);
}
await browser.close();
const pass = results.every(Boolean);
console.log(`RESULT: ${pass ? 'PASS' : 'FAIL'} (${results.filter(Boolean).length}/${results.length})`);
process.exit(pass ? 0 : 1);
