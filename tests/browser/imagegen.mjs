// P6g (demo stack): the "Image" option opens the image tool (model, credits, what happens, demo warning); Generate
// checks the simulated enclave, sends the description sealed (E2EE v4), opens the sealed PNG on the device and shows it
// with a Download button. Nothing is sent to the chat.
// usage: node tests/browser/imagegen.mjs <app url> <out dir>
import { openTools } from './_look.mjs';
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-imagegen'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const r = {};
for (const [tag, viewport] of [['desktop', { width: 1280, height: 860 }], ['mobile', { width: 390, height: 844 }]]) {
  const ctx = await b.newContext({ viewport, acceptDownloads: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  const fail = async (m) => { console.log('FAIL', tag, m, errors); await p.screenshot({ path: `${out}/${tag}-fail.png`, caret: 'initial' }).catch(() => {}); await b.close(); process.exit(1); };
  const sent = []; p.on('request', (q) => { if (q.url().includes('/api/relay')) sent.push(q.postData()?.length ?? 0); });
  await p.goto(url);
  await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 60000 });
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 30000 }).catch(() => {});
  // APP-look: Make image is a tile behind the plus
  const tile = p.locator('.tools .tools-tile').filter({ hasText: /^Make image/ });
  const toggle = { click: async () => { await openTools(p); await tile.click(); } };
  await openTools(p); await tile.waitFor({ timeout: 10000 }).catch(() => fail('no Image option'));
  if (await tile.isDisabled()) await fail('Make image is offered but off: ' + await tile.innerText());
  await toggle.click();
  const panel = p.locator('.image-gen');
  await panel.waitFor({ timeout: 5000 }).catch(() => fail('no image panel'));
  const t = await panel.innerText();
  if (!/Image generation \(simulated\)/.test(t) || !/2 credits per image/.test(t) || !/Demo mode: a simulator .* Do not use real prompts/.test(t)) await fail('panel text: ' + t);
  if (!(await panel.getByRole('button', { name: 'Generate image' }).isDisabled())) await fail('Generate enabled with no description');
  // U-guardgap: the description goes through the prompt guard too
  await panel.locator('textarea').fill('a poster with my card 4242 4242 4242 4242 on it');
  const held = sent.length;
  await panel.getByRole('button', { name: 'Generate image' }).click();
  await panel.getByText('Check before sending').waitFor({ timeout: 5000 }).catch(() => fail('no guard for the image description'));
  await p.waitForTimeout(400);
  if (sent.length !== held) await fail('a request left while the guard was open');
  await p.screenshot({ path: `${out}/${tag}-guard.png`, caret: 'initial' });
  await panel.getByRole('button', { name: 'Remove from description' }).click();
  if ((await panel.locator('textarea').inputValue()) !== 'a poster with my card [card number removed] on it') await fail('description not redacted');
  await panel.locator('textarea').fill('a red lighthouse at dusk');
  await p.screenshot({ path: `${out}/${tag}-panel.png`, caret: 'initial' });
  const before = sent.length;
  await panel.getByRole('button', { name: 'Generate image' }).click();
  await panel.locator('img.image-result').waitFor({ timeout: 60000 }).catch(() => fail('no image shown'));
  const nat = await panel.locator('img.image-result').evaluate((i) => [i.naturalWidth, i.src.slice(0, 5)]);
  if (nat[0] !== 64 || nat[1] !== 'blob:') await fail('image not rendered from a local blob: ' + nat);
  const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 10000 }), panel.getByRole('button', { name: 'Download' }).click()]).catch(() => [undefined]);
  if (!dl || !/^r0-image-.*\.png$/.test(dl.suggestedFilename())) await fail('download: ' + dl?.suggestedFilename());
  if (await p.locator('.msg.user').count()) await fail('something was sent to the chat');
  if (sent.length <= before) await fail('no relay request for the image');
  if (errors.length) await fail('page errors');
  await p.screenshot({ path: `${out}/${tag}-image.png`, caret: 'initial' });
  await panel.getByRole('button', { name: 'Close image tool' }).click();
  if (await panel.count()) await fail('panel did not close');
  // U-unfinished: the picture and the description are still there, also beside a second picture; another chat has none
  await toggle.click();
  if (await panel.locator('img.image-result').count() !== 1 || (await panel.locator('textarea').inputValue()) !== 'a red lighthouse at dusk') await fail('the picture was lost when the tool was closed');
  await panel.getByRole('button', { name: 'Generate image' }).click();
  await panel.locator('img.image-result').nth(1).waitFor({ timeout: 60000 }).catch(() => fail('the second picture replaced the first'));
  if (!(await panel.locator('img.image-result').last().evaluate((i) => i.complete && i.naturalWidth > 0))) await fail('the first picture cannot be shown any more');
  await panel.getByRole('button', { name: 'Remove' }).last().click();
  if (await panel.locator('img.image-result').count() !== 1) await fail('Remove did not remove one picture');
  r[tag] = 'ok';
  await ctx.close();
}
console.log(JSON.stringify({ ok: true, ...r }));
await b.close();
