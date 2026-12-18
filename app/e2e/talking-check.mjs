// The speaking indicator shows in demo mode (demo fakes voice with per-person patches).
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5199/';
const browser = await chromium.launch();
const p = await (await browser.newContext()).newPage();
p.on('pageerror', (e) => console.error('pageerror:', e.message));
await p.goto(BASE);
await p.waitForTimeout(1200);
await p.locator('button:has-text("افزودن سرور"), button:has-text("Add server")').first().click();
await p.waitForSelector('#connect-form');
const inputs = p.locator('#connect-form input');
for (let i = 0; i < await inputs.count(); i++) { const el = inputs.nth(i); if ((await el.inputValue()) === '') await el.fill('Demo'); }
await p.locator('button[type="submit"][form="connect-form"]').click();
await p.waitForTimeout(2000);
let seen = 0;
for (let i = 0; i < 25; i++) {
  seen = Math.max(seen, await p.locator('.avatar.talking').count());
  await p.waitForTimeout(200);
}
const ok = seen > 0;
console.log(ok ? 'PASS' : 'FAIL', 'speaking ring seen in demo', `max=${seen}`);
await browser.close();
process.exit(ok ? 0 : 1);
