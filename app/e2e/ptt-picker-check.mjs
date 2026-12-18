// Browser checks for the talk-key picker (push-to-talk mode).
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
await p.locator('.st-nav button:has-text("میکروفون"), .st-nav button:has-text("Microphone")').first().click();
await p.locator('.segmented button:has-text("فشار دادن برای صحبت"), .segmented button:has-text("Push to talk")').first().click();
await p.waitForSelector('.ptt-picker');

const cap = () => p.locator('.ptt-cap').innerText();
const testBox = p.locator('.ptt-test');
const changeBtn = p.locator('.ptt-actions button').first();
const defaultBtn = p.locator('.ptt-actions button').nth(1);

check('shows current key V', (await cap()) === 'V', `got=${await cap()}`);
check('no hard-coded V in the mode label', !(await p.locator('.segmented').innerText()).includes('(نگه داشتن V)') && !(await p.locator('.segmented').innerText()).includes('hold V'));

// Change to Space
await changeBtn.click();
check('recording shows waiting key', (await cap()) === '…');
await p.keyboard.press('Space');
await p.waitForTimeout(200);
check('Space saved as new key', (await cap()) === 'Space', `got=${await cap()}`);

// Ctrl+X is not allowed for push to talk
await changeBtn.click();
await p.keyboard.press('Control+KeyX');
await p.waitForTimeout(200);
const err = p.locator('.ptt-error');
check('Ctrl combo rejected with message', (await err.count()) === 1 && (await err.innerText()).length > 0);
check('still recording after rejection', (await cap()) === '…');

// Esc cancels, key stays Space
await p.keyboard.press('Escape');
await p.waitForTimeout(200);
check('Esc cancels and keeps Space', (await cap()) === 'Space', `got=${await cap()}`);

// Test in place: hold and release
await p.evaluate(() => document.activeElement && document.activeElement.blur());
check('test idle at start', !(await testBox.evaluate((el) => el.classList.contains('on'))));
await p.keyboard.down('Space');
await p.waitForTimeout(150);
check('holding key lights test', await testBox.evaluate((el) => el.classList.contains('on')));
await p.keyboard.up('Space');
await p.waitForTimeout(150);
check('releasing key clears test', !(await testBox.evaluate((el) => el.classList.contains('on'))));

// Quick pick X
await p.locator('.ptt-chip:has-text("X")').click();
await p.waitForTimeout(150);
check('quick pick X applies', (await cap()) === 'X', `got=${await cap()}`);

// Shortcut list shows the same key (single source)
await p.locator('.st-nav button:has-text("میانبر"), .st-nav button:has-text("Shortcuts")').first().click();
const shortcutKbd = await p.locator('.shortcuts li').nth(2).locator('kbd').innerText();
check('shortcuts list shows same talk key', shortcutKbd === 'X', `got=${shortcutKbd}`);

// Default button restores V
await p.locator('.st-nav button:has-text("میکروفون"), .st-nav button:has-text("Microphone")').first().click();
await defaultBtn.click();
await p.waitForTimeout(150);
check('default restores V', (await cap()) === 'V', `got=${await cap()}`);

// Timeout stops recording by itself
await changeBtn.click();
await p.waitForTimeout(10500);
check('recording stops after 10 seconds', (await cap()) === 'V', `got=${await cap()}`);

const failed = results.filter((x) => !x).length;
console.log(`${results.length - failed}/${results.length} passed`);
await browser.close();
process.exit(failed ? 1 : 0);
