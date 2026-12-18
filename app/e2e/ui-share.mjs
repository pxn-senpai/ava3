// UI test: sharer and viewer in the same browser context (same bookmark, same room).
// The screen picker is replaced by a moving canvas, so no real screen is captured.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE ?? 'http://127.0.0.1:5199/';
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream'] });
const ctx = await browser.newContext();
await ctx.addInitScript(() => {
  navigator.mediaDevices.getDisplayMedia = async () => {
    const c = document.createElement('canvas');
    c.width = 1280; c.height = 720;
    const g = c.getContext('2d');
    let t = 0;
    setInterval(() => { g.fillStyle = `hsl(${t % 360},60%,40%)`; g.fillRect(0, 0, c.width, c.height); t += 3; }, 33);
    return c.captureStream(30);
  };
});

const sharer = await ctx.newPage();
sharer.on('pageerror', (e) => console.error('[sharer] pageerror:', e.message));
await sharer.goto(BASE);
await sharer.waitForTimeout(1500);
await sharer.screenshot({ path: '/tmp/claude-0/ui-1-home.png' });
async function addDemoServer(page) {
  await page.locator('button:has-text("افزودن سرور"), button:has-text("Add server")').first().click();
  await page.waitForSelector('#connect-form');
  const inputs = page.locator('#connect-form input');
  const n = await inputs.count();
  for (let i = 0; i < n; i++) {
    const el = inputs.nth(i);
    if ((await el.inputValue()) === '') await el.fill('Demo');
  }
  await page.locator('button[type="submit"][form="connect-form"]').click();
  await page.waitForTimeout(2500);
}
await addDemoServer(sharer);
await sharer.screenshot({ path: '/tmp/claude-0/ui-2-server.png' });
// Sharer starts sharing from the server rail.
await sharer.locator('.rail-item.share').click();
await sharer.waitForSelector('.share-stage video', { timeout: 15000 });
await sharer.waitForTimeout(1500);
console.log('sharer: stage visible, meta =', await sharer.locator('.share-meta').innerText());

// Viewer: same browser context, so the same bookmark and the same channel room.
const viewer = await ctx.newPage();
viewer.on('pageerror', (e) => console.error('[viewer] pageerror:', e.message));
await viewer.goto(BASE);
await viewer.waitForTimeout(2500);
// Use the bookmark the sharer already has (same id, so the same room). Do not add a new server.
await viewer.locator('button:has-text("اتصال")').first().click();
await viewer.waitForTimeout(2500);
console.log('viewer share bar present:', await viewer.locator('.share-bar').count());
await viewer.locator('.share-watch').click({ timeout: 10000 });
try {
  await viewer.waitForSelector('.share-stage video', { timeout: 20000 });
} catch (e) {
  console.log('viewer state: stage=', await viewer.locator('.share-stage').count(), 'error=', await viewer.locator('.share-error').count() ? await viewer.locator('.share-error').innerText() : '-', 'bar=', await viewer.locator('.share-bar').count() ? await viewer.locator('.share-bar').innerText() : '-');
  await viewer.screenshot({ path: '/tmp/claude-0/ui-viewer-fail.png' });
  await sharer.screenshot({ path: '/tmp/claude-0/ui-sharer-fail.png' });
  await browser.close();
  process.exit(1);
}
await viewer.waitForTimeout(2500);
const frames = await viewer.evaluate(() => document.querySelector('.share-stage video')?.getVideoPlaybackQuality?.().totalVideoFrames ?? -1);
console.log('viewer decoded frames:', frames);
await sharer.screenshot({ path: '/tmp/claude-0/ui-3-sharing.png' });
await viewer.screenshot({ path: '/tmp/claude-0/ui-4-watching.png' });
await browser.close();
console.log(frames > 0 ? 'RESULT: PASS' : 'RESULT: FAIL');
