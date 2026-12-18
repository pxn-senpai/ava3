// Browser checks for the settings batch: desktop notification permission, reset keeps servers.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE ?? 'http://127.0.0.1:5199/';
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };

const browser = await chromium.launch();

async function newPage(permission) {
  const ctx = await browser.newContext();
  await ctx.addInitScript((perm) => {
    // Fake Notification API: permission is set by the test.
    class FakeNotification { constructor(title, opts) { window.__notes = (window.__notes ?? []).concat([{ title, ...opts }]); } }
    FakeNotification.permission = perm;
    FakeNotification.requestPermission = async () => FakeNotification.permission;
    window.Notification = FakeNotification;
  }, permission);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.error('pageerror:', e.message));
  await p.goto(BASE);
  await p.waitForTimeout(1200);
  return p;
}

async function addDemo(p) {
  await p.locator('button:has-text("افزودن سرور"), button:has-text("Add server")').first().click();
  await p.waitForSelector('#connect-form');
  const inputs = p.locator('#connect-form input');
  for (let i = 0; i < await inputs.count(); i++) {
    const el = inputs.nth(i);
    if ((await el.inputValue()) === '') await el.fill('Demo');
  }
  await p.locator('button[type="submit"][form="connect-form"]').click();
  await p.waitForTimeout(2000);
}

async function openSettings(p) {
  await p.locator('button[aria-label="تنظیمات"], button[aria-label="Settings"]').first().click();
  await p.waitForSelector('.st-nav');
}

async function gotoSection(p, faLabel, enLabel) {
  await p.locator(`.st-nav button:has-text("${faLabel}"), .st-nav button:has-text("${enLabel}")`).first().click();
}

// 1) Desktop notifications: granted permission turns it on and stores it.
{
  const p = await newPage('granted');
  await openSettings(p);
  await gotoSection(p, 'اعلان', 'Notif');
  await p.locator('label.select-row:has-text("اعلان دسکتاپ برای پیام‌های خصوصی") input[type="checkbox"]').click();
  await p.waitForTimeout(300);
  const stored = await p.evaluate(() => localStorage.getItem('hamseda.desktopNotify'));
  check('notifications on when permission granted', stored === 'on', `stored=${stored}`);
  await p.close();
}

// 2) Denied permission: stays off, and the note explains why.
{
  const p = await newPage('denied');
  await openSettings(p);
  await gotoSection(p, 'اعلان', 'Notif');
  await p.locator('label.select-row:has-text("اعلان دسکتاپ برای پیام‌های خصوصی") input[type="checkbox"]').click();
  await p.waitForTimeout(300);
  const stored = await p.evaluate(() => localStorage.getItem('hamseda.desktopNotify'));
  const hint = await p.locator('label.select-row:has-text("اعلان دسکتاپ برای پیام‌های خصوصی") + .hint').innerText();
  check('notifications stay off when permission denied', stored !== 'on', `stored=${stored}`);
  check('denied message is shown', hint.includes('مسدود'), hint.slice(0, 60));
  await p.close();
}

// 3) Reset: settings return to defaults, but the server bookmark and its chats stay.
{
  const p = await newPage('granted');
  await addDemo(p);
  await p.evaluate(() => {
    localStorage.setItem('hamseda.lang', 'en');
    localStorage.setItem('hamseda.theme', 'light');
    localStorage.setItem('hamseda.desktopNotify', 'on');
  });
  await openSettings(p);
  await gotoSection(p, "به‌روزرسانی", "Updates");
  const resetBtn = p.locator('.st-plain .field:has(span:has-text("بازنشانی")) button').first();
  await resetBtn.click();      // first click arms it
  await resetBtn.click();      // second click confirms
  await p.waitForTimeout(2500); // page reloads
  const after = await p.evaluate(() => ({
    lang: localStorage.getItem('hamseda.lang'),
    theme: localStorage.getItem('hamseda.theme'),
    notify: localStorage.getItem('hamseda.desktopNotify'),
    keys: Object.keys(localStorage),
  }));
  check('language removed by reset', after.lang === null, `lang=${after.lang}`);
  check('theme removed by reset', after.theme === null, `theme=${after.theme}`);
  check('notify setting removed by reset', after.notify === null, `notify=${after.notify}`);
  const serversRaw = await p.evaluate(() => localStorage.getItem('hamseda.servers'));
  const serverCount = serversRaw ? JSON.parse(serversRaw).length : 0;
  check('server bookmarks kept after reset', serverCount > 0, `servers=${serverCount}`);
  const visibleServers = await p.locator('.rail-item:not(.share):not(.add):not(.pm):not(.home), :text("Demo")').count();
  check('demo server still listed after reset', visibleServers > 0, `count=${visibleServers}`);
  await p.close();
}

await browser.close();
const failed = results.filter((r) => !r).length;
console.log(failed === 0 ? 'RESULT: PASS' : `RESULT: ${failed} FAILED`);
process.exit(failed ? 1 : 0);
