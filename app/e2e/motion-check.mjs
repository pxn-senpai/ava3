// Checks that button motion rules are loaded and only apply with motion allowed.
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5199/';
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const browser = await chromium.launch();
for (const scheme of ['no-preference', 'reduce']) {
  const ctx = await browser.newContext({ reducedMotion: scheme === 'reduce' ? 'reduce' : 'no-preference' });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.error('pageerror:', e.message));
  await p.goto(BASE);
  await p.waitForTimeout(1200);
  await p.locator('button[aria-label="تنظیمات"], button[aria-label="Settings"]').first().click();
  await p.waitForSelector('.st-nav');
  await p.locator('.st-nav button:has-text("میانبرها"), .st-nav button:has-text("Shortcuts")').first().click();
  const info = await p.evaluate(() => {
    const btn = document.querySelector('.btn');
    if (!btn) return { transition: 'NO_BTN', anim: '' };
    const cs = getComputedStyle(btn);
    return { transition: cs.transitionProperty, anim: cs.animationName };
  });
  if (scheme === 'no-preference') {
    check('ordinary buttons have motion transition', info.transition.includes('transform'), info.transition);
  } else {
    check('reduced motion: no transition added', !info.transition.includes('transform'), info.transition);
  }
  await ctx.close();
}
const failed = results.filter((x) => !x).length;
console.log(`${results.length - failed}/${results.length} passed`);
await browser.close();
process.exit(failed ? 1 : 0);
