// Browser checks for priority 1: voice threshold, mic gain, noise suppression, editable shortcuts.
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
const keysRow = (p, i) => p.locator('.shortcuts li').nth(i);

// 1) Input section: sliders and noise switch store their values and survive a reload.
{
  const p = await newPage();
  await openSettings(p);
  await gotoSection(p, 'میکروفون', 'Microphone');
  // Gain slider is the last range input in this section (threshold shows only in voice mode).
  const gain = p.locator('.st-body input[type="range"]').last();
  await gain.fill('150');
  await p.waitForTimeout(200);
  check('mic gain stored', (await stored(p, 'hamseda.micGain')) === '150', `stored=${await stored(p, 'hamseda.micGain')}`);

  const thr = p.locator('.st-body input[type="range"]').first();
  await thr.fill('-30');
  await p.waitForTimeout(200);
  check('voice threshold stored', (await stored(p, 'hamseda.voiceThreshold')) === '-30');

  await p.locator('.st-body input[type="checkbox"]').last().click();
  await p.waitForTimeout(200);
  check('noise suppression on', (await stored(p, 'hamseda.noiseSuppression')) === 'on');

  await p.reload();
  await p.waitForTimeout(1000);
  await openSettings(p);
  await gotoSection(p, 'میکروفون', 'Microphone');
  check('values survive reload', (await p.locator('.st-body input[type="range"]').last().inputValue()) === '150'
    && (await p.locator('.st-body input[type="range"]').first().inputValue()) === '-30');
  await p.close();
}

// 2) Editable shortcuts: change, reject bad keys, cancel with Esc, reset.
{
  const p = await newPage();
  await openSettings(p);
  await gotoSection(p, 'میانبر', 'Shortcut');
  check('default mute label shown', (await keysRow(p, 0).locator('kbd').innerText()) === 'Ctrl+Shift+M');

  // Change mute to Ctrl+Shift+X.
  await keysRow(p, 0).locator('button').click();
  await p.keyboard.press('Control+Shift+KeyX');
  await p.waitForTimeout(200);
  const m1 = JSON.parse((await stored(p, 'hamseda.keys')) ?? '{}');
  check('mute changed to Ctrl+Shift+X', m1.mute?.code === 'KeyX' && m1.mute?.ctrl === true && m1.mute?.shift === true, JSON.stringify(m1.mute));
  check('label updated', (await keysRow(p, 0).locator('kbd').innerText()) === 'Ctrl+Shift+X');

  // Plain letter for mute must be refused and nothing is stored.
  await keysRow(p, 1).locator('button').click();
  await p.keyboard.press('KeyQ');
  await p.waitForTimeout(200);
  const err1 = await p.locator('[role="alert"]').innerText();
  check('deafen without modifier refused', (await keysRow(p, 1).locator('kbd').innerText()) === 'Ctrl+Shift+D' && err1.length > 0, err1);

  // Same key as mute is a conflict.
  await p.keyboard.press('Control+Shift+KeyX');
  await p.waitForTimeout(200);
  const err2 = await p.locator('[role="alert"]').innerText();
  check('deafen conflict refused', (await keysRow(p, 1).locator('kbd').innerText()) === 'Ctrl+Shift+D' && err2.length > 0, err2);

  // Escape cancels recording: the button goes back to "Change".
  await keysRow(p, 2).locator('button').click();
  await p.keyboard.press('Escape');
  await p.waitForTimeout(200);
  check('Esc cancels recording', (await keysRow(p, 2).locator('button').innerText()) !== '' && (await p.locator('.st-nav').count()) === 1 && (await keysRow(p, 2).locator('kbd').innerText()) === 'V');

  // Push-to-talk may be a plain key; with a modifier it is refused.
  await keysRow(p, 2).locator('button').click();
  await p.keyboard.press('Control+KeyG');
  await p.waitForTimeout(200);
  check('ptt with modifier refused', (await keysRow(p, 2).locator('kbd').innerText()) === 'V');
  await p.keyboard.press('KeyG');
  await p.waitForTimeout(200);
  const m2 = JSON.parse((await stored(p, 'hamseda.keys')) ?? '{}');
  check('ptt changed to G', m2.ptt?.code === 'KeyG' && m2.ptt?.ctrl === false);

  // Reset restores the defaults.
  await p.locator('.st-body button:has-text("بازنشانی میانبرها"), .st-body button:has-text("Reset shortcuts")').click();
  await p.waitForTimeout(200);
  const m3 = JSON.parse((await stored(p, 'hamseda.keys')) ?? '{}');
  check('reset restores defaults', m3.mute?.code === 'KeyM' && m3.deafen?.code === 'KeyD' && m3.ptt?.code === 'KeyV');
  await p.close();
}

// 3) Outgoing messages map to the core actions.
{
  const p = await newPage();
  const out = await p.evaluate(async () => {
    const m = await import('/src/bridge.ts');
    return {
      gain: m.toCoreAction({ type: 'setMicGain', gain: 1.5 }),
      ns: m.toCoreAction({ type: 'setNoiseSuppression', on: true }),
    };
  });
  check('setMicGain maps to core', JSON.stringify(out.gain) === JSON.stringify({ type: 'setMicGain', gain: 1.5 }));
  check('setNoiseSuppression maps to core', JSON.stringify(out.ns) === JSON.stringify({ type: 'setNoiseSuppression', on: true }));
  await p.close();
}

await browser.close();
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
