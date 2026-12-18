// Home page behaviour: profile picture, emoji and blank names, search, menu keys, delete, name save.
// Usage: VITE_STATIC_DEMO=1 npx vite --port 5199, then `node e2e/home-check.mjs`.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE ?? 'http://127.0.0.1:5199/';
const mk = (i, name, address) => ({ id: 's' + i, mode: 'desktop', name, address, port: 9987, nickname: 'Pxn', query: { port: 10011, protocol: 'raw' } });
const SERVERS = [mk(1, '😀 Emoji', '10.1.1.1'), mk(2, 'Friends', 'voice.friends.org'), mk(3, '  ', '3.3.3.3')];
const PIC = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let failed = 0;
const check = (name, ok, detail = '') => {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + detail}`);
	if (!ok) failed++;
};
const cards = (p) => p.locator('.srv-grid > .srv-card:not(.srv-add-card)');

const browser = await chromium.launch();
const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
p.on('pageerror', (e) => check('no page errors', false, e.message));
await p.goto(BASE);
await p.evaluate(([s, pic]) => {
	localStorage.clear();
	localStorage.setItem('hamseda.servers', JSON.stringify(s));
	localStorage.setItem('hamseda.profile', JSON.stringify({ bio: '', picture: pic }));
}, [SERVERS, PIC]);
await p.reload();
await p.waitForSelector('.srv-card');

check('header button shows the saved profile picture', (await p.locator('.srv-profile-btn img').count()) === 1);
const letters = await p.locator('.srv-avatar').allInnerTexts();
check('emoji name gives a whole emoji, not a broken character', letters[0] === '😀', JSON.stringify(letters));
check('blank name falls back to the address', (await p.locator('.srv-name').nth(2).innerText()).trim() === '3.3.3.3' && letters[2] === '3', JSON.stringify(letters));
const title = await p.locator('.srv-title > div:not(.srv-title-actions)').boundingBox();
const pbtn = await p.locator('.srv-profile-btn').boundingBox();
check('title sits next to the profile picture', !!title && !!pbtn && Math.abs((pbtn.x - (title.x + title.width))) < 60, JSON.stringify({ title, pbtn }));

await p.fill('.srv-search input', 'voice');
check('search by address', (await cards(p).count()) === 1);
await p.fill('.srv-search input', 'zzz');
check('no-match message', (await p.locator('.srv-none').count()) === 1 && (await cards(p).count()) === 0);
await p.fill('.srv-search input', '');
await p.keyboard.press('Control+k');
check('Ctrl+K focuses the search', await p.evaluate(() => document.activeElement?.closest('.srv-search') !== null));

await p.locator('.srv-more').first().click();
check('menu opens', (await p.locator('.srv-menu').count()) === 1);
await p.keyboard.press('Escape');
await p.waitForTimeout(150);
check('Escape closes the menu', (await p.locator('.srv-menu').count()) === 0);
await p.locator('.srv-more').first().click();
await p.locator('.srv-menu .danger').click();
check('delete asks to confirm', (await cards(p).count()) === 3);
await p.locator('.srv-menu .danger').click();
await p.waitForTimeout(200);
check('second click deletes', (await cards(p).count()) === 2);

// A dialog opened right after the page appears (during its entry animation) must still cover the window.
await p.reload();
await p.waitForSelector('.srv-card');
await p.locator('.srv-icon-btn:has(svg.lucide-bell)').click();
await p.waitForSelector('.modal-backdrop');
await p.waitForTimeout(600);
const early = await p.locator('.modal-backdrop').boundingBox();
check('dialog opened right after load covers the window', !!early && early.x === 0 && early.y === 0 && early.width >= 1279, JSON.stringify(early));
await p.keyboard.press('Escape');
await p.waitForTimeout(150);
// "What's new" must cover the whole window, not sit inside the page.
await p.locator('.srv-icon-btn:has(svg.lucide-bell)').click();
await p.waitForSelector('.modal-backdrop');
const bd = await p.locator('.modal-backdrop').boundingBox();
const bdPos = await p.evaluate(() => getComputedStyle(document.querySelector('.modal-backdrop')).position);
check('"What\'s new" backdrop is fixed and covers the window', bdPos === 'fixed' && !!bd && bd.x === 0 && bd.y === 0 && bd.width >= 1279 && bd.height >= 719, JSON.stringify({ bdPos, bd }));
await p.keyboard.press('Escape');
await p.waitForTimeout(150);
await p.locator('.srv-profile-btn').click();
await p.waitForSelector('.srv-page');
await p.locator('.srv-profile-tabs button').nth(1).click();
await p.fill('.srv-field input', '   ');
check('blank name cannot be saved', await p.locator('.srv-field-row .btn').isDisabled());
await browser.close();
console.log(failed ? `\n${failed} failed` : '\nALL PASSED');
process.exit(failed ? 1 : 0);
