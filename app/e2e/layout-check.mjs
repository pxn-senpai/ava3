// Layout check at several window sizes: no text sticking out in the settings, and the server
// card keeps a normal-sized connect button.
// Usage: start the demo UI (VITE_STATIC_DEMO=1 npx vite --port 5199), then `node e2e/layout-check.mjs`.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE ?? 'http://127.0.0.1:5199/';
const SIZES = [[1920, 1080], [1366, 768], [1024, 640], [800, 600], [640, 480]];
const SERVERS = [
	{ id: 'a', mode: 'desktop', name: 'سرور تیم‌اسپیک دوستان خیلی طولانی با اسم بلند', address: 'x.example.org', port: 9987, nickname: 'k', query: { port: 10011, protocol: 'raw' } },
	{ id: 'b', mode: 'desktop', name: 'Gaming', address: '1.2.3.4', port: 9987, nickname: 'P', query: { port: 10011, protocol: 'raw' } },
];

let failed = 0;
const check = (name, ok, detail = '') => {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + detail}`);
	if (!ok) failed++;
};

// Problems inside the settings panel: boxes sticking out sideways, or text cut off.
const scanPanel = () => {
	const body = document.querySelector('.st-body');
	if (!body) return ['no settings panel'];
	const box = body.getBoundingClientRect();
	const bad = [];
	const label = (e) => `${e.tagName.toLowerCase()}.${String(e.className).trim().split(/\s+/)[0]} "${(e.textContent || '').trim().slice(0, 24)}"`;
	for (const e of body.querySelectorAll('*')) {
		const cs = getComputedStyle(e);
		if (cs.display === 'none' || cs.visibility === 'hidden') continue;
		const r = e.getBoundingClientRect();
		if (!r.width || !r.height) continue;
		if (r.right > box.right + 1 || r.left < box.left - 1) bad.push(`sticks out: ${label(e)}`);
		if (e.scrollWidth > e.clientWidth + 2 && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll') bad.push(`cut: ${label(e)}`);
	}
	if (body.scrollWidth > body.clientWidth + 2) bad.push('panel scrolls sideways');
	return [...new Set(bad)].slice(0, 6);
};

const browser = await chromium.launch();
for (const [w, h] of SIZES) {
	const p = await browser.newPage({ viewport: { width: w, height: h } });
	p.on('pageerror', (e) => console.error('pageerror:', e.message));
	await p.goto(BASE);
	await p.evaluate((s) => { localStorage.clear(); localStorage.setItem('hamseda.servers', JSON.stringify(s)); }, SERVERS);
	await p.reload();
	await p.waitForSelector('.srv-card .srv-btn', { timeout: 30000 });
	await p.waitForTimeout(300);

	const btn = await p.locator('.srv-grid > .srv-card .srv-btn').first().boundingBox();
	const card = await p.locator('.srv-grid > .srv-card').first().boundingBox();
	check(`${w}x${h}: connect button is a normal size`, !!btn && btn.height >= 30 && btn.width >= 90, JSON.stringify(btn));
	check(`${w}x${h}: connect button is inside its card`, !!btn && !!card && btn.x >= card.x - 1 && btn.x + btn.width <= card.x + card.width + 1 && btn.y + btn.height <= card.y + card.height + 1);

	await p.locator('.srv-icon-btn:has(svg.lucide-settings)').first().click();
	await p.waitForSelector('.st-nav');
	const n = await p.locator('.st-nav button').count();
	for (let i = 0; i < n; i++) {
		await p.locator('.st-nav button').nth(i).click();
		await p.waitForTimeout(200);
		const name = (await p.locator('.st-nav button').nth(i).innerText()).trim();
		const bad = await p.evaluate(scanPanel);
		check(`${w}x${h}: settings "${name}" has no sticking-out text`, bad.length === 0, bad.join('; '));
	}
	await p.close();
}
await browser.close();
console.log(failed ? `\n${failed} failed` : '\nALL PASSED');
process.exit(failed ? 1 : 0);
