// NIGHT-52a: a phone set to "Increase contrast" (prefers-contrast: more), or Settings > Contrast > Stronger. The thin
// borders of the standard look are 1.3:1 to 1.9:1 on black, so a low-vision user could not see where the message box,
// the persona choice or the chat options are. Checks, through set-up, the first answer, its check, the side menu and
// Settings, that every field and every bordered or filled control has an edge or fill of at least 3:1 against what is
// behind it (WCAG 1.4.11), with the device setting and with the Settings choice (kept after a reload, not reported as
// a change from outside). The standard look must still fail the same check (it stays as designed; guards the probe).
// usage: node tests/browser/contrastmore.mjs <app url> [outDir]
import { showChecks } from './_look.mjs';
import { chromium, browserName } from './_browser.mjs';
import { settingsPage } from './_acct.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-contrastmore'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const scan = (p, tag) => p.evaluate((tag) => {
  const parse = (c) => { const m = c.match(/[\d.]+/g); if (!m) return null; const [r, g, b, a = 1] = m.map(Number); return { r, g, b, a: m.length === 4 ? a : 1 }; };
  const L = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const cr = (a, b) => { const x = L(a), y = L(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const behind = (el) => { for (let e = el.parentElement; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0.5) return c; } return { r: 0, g: 0, b: 0 }; };
  const edgeOf = (el, back) => { const s = getComputedStyle(el); const bw = parseFloat(s.borderTopWidth) || 0; const bc = parse(s.borderTopColor); return bw >= 1 && bc && bc.a > 0.5 ? cr(bc, back) : 1; };
  const bad = [];
  for (const el of document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=range]), textarea, select, button, [role=button]')) {
    const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight) continue;
    const s = getComputedStyle(el); if (s.visibility === 'hidden' || s.opacity === '0') continue;
    const back = behind(el); const bg = parse(s.backgroundColor);
    const fill = bg && bg.a > 0.5 ? cr(bg, back) : 1;
    let edge = edgeOf(el, back);
    const field = /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
    // a field without its own border sits in a bordered box (the side menu's search)
    if (field && edge === 1 && el.parentElement) edge = edgeOf(el.parentElement, behind(el.parentElement));
    // icon buttons are told by their icon; a tapped one keeps a faint hover fill on touch screens
    if (el.classList.contains('icon') && !field) continue;
    const shaped = field || (parseFloat(s.borderTopWidth) >= 1 && parse(s.borderTopColor)?.a > 0.5) || (bg && bg.a > 0.5 && fill > 1.01);
    if (shaped && Math.max(fill, edge) < 3) bad.push(`${tag}: ${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} "${(el.getAttribute('aria-label') || el.innerText || el.placeholder || '').trim().slice(0, 40)}" ${Math.max(fill, edge).toFixed(2)}:1`);
  }
  return bad;
}, tag);
async function walk(contrast, viaSettings) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: browserName === 'chromium', contrast, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage(); p.setDefaultTimeout(15000); p.on('pageerror', (e) => errors.push(String(e)));
  const bad = []; const name = viaSettings ? 'setting' : contrast;
  // set-up is scanned in the runs where the look is set before r0 opens (the Settings choice comes after set-up);
  // the waits let border transitions (120 ms) end, e.g. when the passkey answer turns a button into an outline one
  const early = !viaSettings;
  await p.goto(url); await p.getByText('Skip intro').waitFor(); await p.waitForTimeout(400); if (early) bad.push(...await scan(p, 'intro'));
  await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').waitFor(); await p.waitForTimeout(400); if (early) bad.push(...await scan(p, 'setup'));
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).first().waitFor({ timeout: 30000 });
  if (viaSettings) {
    await p.getByLabel('Menu', { exact: true }).click(); const d = await settingsPage(p, 'Contrast'); // APP-look: Settings > Contrast (the row opens the page with the choice)
    await d.locator('.spage').getByRole('button', { name: /^Contrast/ }).click(); await p.getByRole('option', { name: 'Stronger' }).click(); await p.waitForTimeout(400);
    bad.push(...await scan(p, 'settings'));
    await d.getByRole('button', { name: 'Back', exact: true }).click(); await d.locator('.settings2').waitFor(); await p.waitForTimeout(400); bad.push(...await scan(p, 'settings rows')); // APP-look: and the rows of Settings
    await p.reload(); await p.locator('.composer textarea').waitFor();
  }
  await p.waitForTimeout(500); bad.push(...await scan(p, 'empty'));
  await p.screenshot({ path: `${out}/${browserName}-${name}-empty.png`, caret: 'initial' });
  await p.locator('.composer textarea').fill('Explain how a TEE protects a prompt'); await p.locator('.send').tap();
  await p.locator('.send.stop').waitFor({ state: 'detached', timeout: 30000 }); await p.waitForTimeout(400); bad.push(...await scan(p, 'answer'));
  await showChecks(p); // APP-look: More > Show checks
  await p.waitForTimeout(500); bad.push(...await scan(p, 'check'));
  await p.screenshot({ path: `${out}/${browserName}-${name}-check.png`, caret: 'initial' });
  await p.getByLabel('Menu', { exact: true }).tap(); await p.waitForTimeout(400); bad.push(...await scan(p, 'menu'));
  if (viaSettings) { const warn = await p.getByText(/Something outside r0 changed this page/).allInnerTexts(); assert.deepEqual(warn, [], 'the setting is not reported as a change from outside'); }
  await ctx.close();
  return bad;
}
try {
  const standard = await walk('no-preference');
  assert.ok(standard.length > 0, 'the standard look keeps its thin borders (and the check still finds them)');
  const more = await walk('more');
  assert.deepEqual(more, [], 'with Increase contrast every control edge is at least 3:1');
  const setting = await walk('no-preference', true);
  assert.deepEqual(setting, [], 'with Settings > Contrast > Stronger every control edge is at least 3:1');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, browser: browserName, standardLowEdges: standard.length }));
} finally { await b.close(); }
