// New color themes apply to the whole app; the background layer switches on and off.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5199/';
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const browser = await chromium.launch();
const p = await (await browser.newContext()).newPage();
p.on('pageerror', (e) => console.error('pageerror:', e.message));
await p.goto(BASE);
await p.waitForTimeout(1200);
await p.locator('button[aria-label="تنظیمات"], button[aria-label="Settings"]').first().click();
await p.waitForSelector('.st-nav');
await p.locator('.st-nav button:has-text("ظاهر"), .st-nav button:has-text("Appearance")').first().click();

const themes = [['persian', 'کاشی ایرانی'], ['aurora', 'شفق شمالی'], ['sakura', 'گیلاس بهاری'], ['forest', 'جنگل'], ['sunset', 'غروب کویر'], ['cyber', 'شبکه‌ی نئون'],
  ['paper', 'کاغذ کاهی'], ['lavender', 'اسطوخودوس'], ['mint', 'نعنای تازه'], ['peach', 'هلوی گرم'], ['mono', 'سیاه و سفید'],
  ['ruby', 'یاقوت سرخ'], ['volt', 'صاعقه‌ی لیمویی'], ['terminal', 'ترمینال سبز'], ['ember', 'اخگر'], ['royal', 'سلطنتی']];
const seen = new Set();
for (const [id, label] of themes) {
  await p.locator(`.theme-item:has-text("${label}")`).first().click();
  await p.waitForTimeout(120);
  const attr = await p.evaluate(() => document.documentElement.dataset.theme);
  const bg = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
  check(`theme ${id} applied`, attr === id, `attr=${attr}`);
  seen.add(bg);
}
check('each new theme has its own background color', seen.size === themes.length, `distinct=${seen.size}`);
check('background controls hidden outside the desktop app', (await p.locator('.bg-settings').count()) === 0);

// Background layer: switch on by hand (what the app does when a picture is stored)
await p.evaluate(() => {
  const el = document.documentElement;
  el.classList.add('has-bg');
  el.style.setProperty('--bg-image', 'url("data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")');
  el.style.setProperty('--bg-opacity', '0.55');
  el.style.setProperty('--bg-blur', '6px');
});
await p.waitForTimeout(150);
const onBody = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
check('body turns transparent with a picture', /rgba\(0, 0, 0, 0\)|transparent/.test(onBody), onBody);
const probe = await p.evaluate(() => {
  const d = document.createElement('div');
  d.className = 'rail';
  document.body.appendChild(d);
  document.documentElement.classList.remove('has-bg');
  const off = getComputedStyle(d).backgroundColor;
  document.documentElement.classList.add('has-bg');
  const on = getComputedStyle(d).backgroundColor;
  d.remove();
  return { off, on };
});
check('rail turns see-through with a picture', probe.off !== probe.on && probe.on !== 'rgba(0, 0, 0, 0)', `${probe.off} -> ${probe.on}`);

const failed = results.filter((x) => !x).length;
console.log(`${results.length - failed}/${results.length} passed`);
await browser.close();
process.exit(failed ? 1 : 0);
