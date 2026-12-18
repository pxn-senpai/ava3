// Browser checks for priority 2: notification settings, log settings (desktop only) and popup helper.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE ?? 'http://127.0.0.1:5199/';
const results = [];
const check = (name, ok, extra = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
};

const browser = await chromium.launch();

async function newPage() {
  const ctx = await browser.newContext();
  // Fake Notification API that records popups; permission granted.
  await ctx.addInitScript(() => {
    class FakeNotification {
      constructor(title, opts) { window.__notes = (window.__notes ?? []).concat([{ title, ...opts }]); }
    }
    FakeNotification.permission = 'granted';
    FakeNotification.requestPermission = async () => 'granted';
    window.Notification = FakeNotification;
  });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.error('pageerror:', e.message));
  await p.goto(BASE);
  await p.waitForTimeout(1200);
  return p;
}

async function openSettings(p) {
  await p.locator('button[aria-label="تنظیمات"], button[aria-label="Settings"]').first().click();
  await p.waitForSelector('.st-nav');
}

async function gotoSection(p, faLabel, enLabel) {
  await p.locator(`.st-nav button:has-text("${faLabel}"), .st-nav button:has-text("${enLabel}")`).first().click();
}

const stored = (p, key) => p.evaluate((k) => localStorage.getItem(k), key);

// 1) Notification settings: defaults, change, persist.
{
  const p = await newPage();
  await openSettings(p);
  await gotoSection(p, 'اعلان', 'Notif');
  const mentionsBtn = p.locator('button[role="radio"]:has-text("فقط وقتی اسمم گفته شود")');
  check('default: only when my name is mentioned', (await mentionsBtn.getAttribute('aria-checked')) === 'true');

  await p.locator('button[role="radio"]:has-text("همه‌ی پیام‌ها")').click();
  await p.waitForTimeout(150);
  check('channel notify saved as all', (await stored(p, 'hamseda.channelNotify')) === 'all');

  await p.locator('label.select-row:has-text("کسی وارد کانال من شد") input[type="checkbox"]').click();
  await p.locator('label.select-row:has-text("کسی از کانال من خارج شد") input[type="checkbox"]').click();
  await p.waitForTimeout(150);
  check('join popup saved on', (await stored(p, 'hamseda.notifyJoin')) === 'on');
  check('leave popup saved on', (await stored(p, 'hamseda.notifyLeave')) === 'on');

  await p.reload();
  await p.waitForTimeout(1000);
  await openSettings(p);
  await gotoSection(p, 'اعلان', 'Notif');
  check('values survive reload', (await p.locator('button[role="radio"]:has-text("همه‌ی پیام‌ها")').getAttribute('aria-checked')) === 'true');
  await p.close();
}

// 2) Desktop-only rows are hidden in the browser.
{
  const p = await newPage();
  await openSettings(p);
  check('logs section hidden in browser', (await p.locator('.st-nav button:has-text("لاگ‌ها"), .st-nav button:has-text("Logs")').count()) === 0);
  await gotoSection(p, 'برنامه', 'App');
  check('start with Windows hidden in browser', (await p.locator('text=اجرا همراه ویندوز').count()) === 0);
  await p.close();
}

// 3) Popup helper: shows when unfocused and allowed; not when focused.
{
  const p = await newPage();
  const res = await p.evaluate(async () => {
    const m = await import('/src/lib/notify.ts');
    const realHasFocus = document.hasFocus.bind(document);
    document.hasFocus = () => false;
    const away = m.canPopup();
    m.popup('Ali', 'hello', 'test-tag');
    document.hasFocus = () => true;
    const focused = m.canPopup();
    document.hasFocus = realHasFocus;
    return { away, focused, notes: window.__notes ?? [] };
  });
  check('popup shown when window is in background', res.away === true);
  check('no popup check when window is focused', res.focused === false);
  check('popup has title and body', res.notes.length === 1 && res.notes[0].title === 'Ali' && res.notes[0].body === 'hello');
  await p.close();
}

// 4) Reset removes the new keys.
{
  const p = await newPage();
  await p.evaluate(() => {
    localStorage.setItem('hamseda.channelNotify', 'all');
    localStorage.setItem('hamseda.notifyJoin', 'on');
    localStorage.setItem('hamseda.chatLog', 'on');
    localStorage.setItem('hamseda.logMaxMb', '50');
  });
  await p.reload();
  await p.waitForTimeout(800);
  await openSettings(p);
  await gotoSection(p, 'به‌روزرسانی', 'Updates');
  await p.locator('.st-body button:has-text("بازنشانی تنظیمات"), .st-body button:has-text("Reset settings")').first().click();
  await p.locator('.st-body button:has-text("دوباره بزنید")').first().click();
  await p.waitForTimeout(1200);
  const left = await p.evaluate(() => ['hamseda.channelNotify', 'hamseda.notifyJoin', 'hamseda.chatLog', 'hamseda.logMaxMb'].map((k) => localStorage.getItem(k)));
  check('reset removes log and notify keys', left.every((v) => v === null), JSON.stringify(left));
  await p.close();
}

await browser.close();
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
