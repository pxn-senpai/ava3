// Appearance section: theme and background moved here; icon style, font, text size and tray color work.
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
await p.waitForTimeout(1200);
await p.locator('button[aria-label="تنظیمات"], button[aria-label="Settings"]').first().click();
await p.waitForSelector('.st-nav');

const appearance = p.locator('.st-nav button:has-text("ظاهر"), .st-nav button:has-text("Appearance")').first();
check('Appearance entry exists in the settings menu', (await appearance.count()) === 1);
await appearance.click();
await p.waitForTimeout(100);
check('theme picker is in Appearance', (await p.locator('[aria-label="تم"], [aria-label="Theme"]').count()) === 1);

// Not in the general section any more
await p.locator('.st-nav button').first().click();
await p.waitForTimeout(100);
check('theme picker is no longer in the general section', (await p.locator('[aria-label="تم"], [aria-label="Theme"]').count()) === 0);
await appearance.click();
await p.waitForTimeout(100);

// Icon style
const iconGroup = p.locator('[aria-label="سبک آیکون‌ها"], [aria-label="Icon style"]');
await iconGroup.locator('button').nth(2).click(); // bold
await p.waitForTimeout(100);
const stroke = await p.evaluate(() => document.documentElement.style.getPropertyValue('--icon-stroke'));
check('bold icon style sets the stroke variable', stroke === '2.75', `stroke=${stroke}`);
const iconWidth = await p.evaluate(() => {
  const svg = document.querySelector('.st-nav svg[stroke-width]');
  return svg ? getComputedStyle(svg).strokeWidth : 'none';
});
check('line icons really get the bold stroke', parseFloat(iconWidth) === 2.75, `computed=${iconWidth}`);
check('icon style is saved', (await p.evaluate(() => localStorage.getItem('hamseda.iconStyle'))) === 'bold');
await iconGroup.locator('button').nth(0).click(); // thin
await p.waitForTimeout(80);
check('thin icon style sets 1.25', (await p.evaluate(() => document.documentElement.style.getPropertyValue('--icon-stroke'))) === '1.25');
await iconGroup.locator('button').nth(1).click(); // normal
await p.waitForTimeout(80);
check('normal icon style is the default 2', (await p.evaluate(() => document.documentElement.style.getPropertyValue('--icon-stroke'))) === '2');

// Font
const fontGroup = p.locator('[aria-label="فونت"], [aria-label="Font"]');
check('font picker has the three ready fonts', (await fontGroup.locator('button').count()) === 3);
check('custom font upload is hidden outside the desktop app', (await p.locator('.font-add').count()) === 0);
await fontGroup.locator('button:has-text("نوتو نسخ")').click();
await p.waitForTimeout(100);
const fontVar = await p.evaluate(() => document.documentElement.style.getPropertyValue('--font'));
const bodyFont = await p.evaluate(() => getComputedStyle(document.body).fontFamily);
check('Noto Naskh sets the interface font', fontVar.includes('Noto Naskh Arabic') && bodyFont.includes('Noto Naskh Arabic'), bodyFont.slice(0, 40));
await fontGroup.locator('button:has-text("وزیرمتن")').click();
await p.waitForTimeout(80);
check('Vazirmatn is back as the default font', (await p.evaluate(() => document.documentElement.style.getPropertyValue('--font'))).includes('Vazirmatn'));
check('font choice is saved', (await p.evaluate(() => localStorage.getItem('hamseda.uiFont'))) === 'vazir');

// Text size
const sizeGroup = p.locator('[aria-label="اندازه‌ی متن"], [aria-label="Text size"]');
await sizeGroup.locator('button').nth(2).click(); // large
await p.waitForTimeout(100);
check('large text sets zoom 1.12', (await p.evaluate(() => document.documentElement.style.getPropertyValue('zoom'))) === '1.12');
await sizeGroup.locator('button').nth(0).click(); // small
await p.waitForTimeout(80);
check('small text sets zoom 0.92', (await p.evaluate(() => document.documentElement.style.getPropertyValue('zoom'))) === '0.92');
await sizeGroup.locator('button').nth(1).click(); // medium
await p.waitForTimeout(80);
check('medium text removes zoom', (await p.evaluate(() => document.documentElement.style.getPropertyValue('zoom'))) === '');

// Theme picker: diamond swatches, active one marked
const themeItems = p.locator('.theme-item');
check('theme picker shows all 21 themes', (await themeItems.count()) === 21);
await p.locator('.theme-item:has-text("کاشی ایرانی")').click();
check('active theme is marked', (await p.locator('.theme-item.on').count()) === 1);
await p.locator('.theme-reset').click();
check('reset goes back to the dark theme', (await p.evaluate(() => document.documentElement.dataset.theme)) === 'dark');

// Desktop-only controls stay hidden in the browser
check('tray color is hidden outside the desktop app', (await p.locator('[aria-label="رنگ آیکون تری"], [aria-label="Tray icon color"]').count()) === 0);
check('background controls hidden outside the desktop app', (await p.locator('.bg-settings').count()) === 0);


await browser.close();
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
