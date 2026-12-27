// NIGHT-1aa (demo stack, phone size): a pressed control shows it on touch screens (no hover there), the browser's tap
// flash is off for it, reduced motion keeps the colour change without the shrink. Usage: node tests/browser/pressfeedback.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
async function run(reduced) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: browserName === 'chromium', reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const p = await ctx.newPage(); p.setDefaultTimeout(30000);
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  assert.equal(await p.evaluate(() => matchMedia('(hover: none)').matches), true, 'not a touch screen');
  const next = p.getByRole('button', { name: /^Next/ }); await next.waitFor();
  const skip = p.getByText('Skip intro');
  const style = (loc) => loc.evaluate((e) => { const s = getComputedStyle(e); return { bg: s.backgroundColor, filter: s.filter, transform: s.transform, tap: s.webkitTapHighlightColor }; });
  const before = await style(next);
  if (browserName === 'chromium') {
    const cdp = await ctx.newCDPSession(p); await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument');
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: 'button.btn' });
    const id = nodeIds.at(-1); await cdp.send('CSS.forcePseudoState', { nodeId: id, forcedPseudoClasses: ['active'] });
    const pressed = await p.evaluate(() => { const e = [...document.querySelectorAll('button.btn')].at(-1); const s = getComputedStyle(e); return { filter: s.filter, transform: s.transform, text: e.textContent }; });
    assert.match(pressed.filter, /brightness\(0\.85\)/, `no press feedback on ${pressed.text}`);
    if (reduced) assert.equal(pressed.transform, 'none', 'shrinks under reduced motion'); else assert.notEqual(pressed.transform, 'none', 'no shrink');
    assert.equal(before.filter, 'none');
    // NIGHT-2aa: a box with the chip class (a form or div holding controls) never shrinks: the transform made it the
    // frame of a fixed sheet inside it, which jumped away under the finger
    await p.evaluate(() => { for (const t of ['div', 'form']) { const e = document.createElement(t); e.className = 'chip pf-box'; e.textContent = 'box'; document.body.append(e); } });
    const { root: r2 } = await cdp.send('DOM.getDocument');
    for (const { nodeId } of (await cdp.send('DOM.querySelectorAll', { nodeId: r2.nodeId, selector: '.pf-box' })).nodeIds.map((nodeId) => ({ nodeId }))) await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['active'] });
    const boxes = await p.evaluate(() => [...document.querySelectorAll('.pf-box')].map((e) => getComputedStyle(e).transform));
    assert.deepEqual(boxes, ['none', 'none'], 'a pressed chip box shrinks');
    await p.evaluate(() => document.querySelectorAll('.pf-box').forEach((e) => e.remove()));
  }
  assert.equal(before.tap, 'rgba(0, 0, 0, 0)', 'browser tap flash still on');
  await skip.waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
}
await run(false); await run(true);
await b.close();
console.log(`pressfeedback: all passed (${browserName})`);
