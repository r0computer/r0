// E2E, PHALA-relay part 1, on the local stand-in (no Phala). Needs its own stack, started by this script's helper:
//   bash tests/browser/phalarelay-stack.sh start    (app built with VITE_R0_ENCLAVE_RELAY, gateway told about the
//   relay, the relay in simulated enclave mode on 127.0.0.1:18790, a fake Base node on 18546)
// Checks: Settings offers "Relay: r0 / Enclave at Phala" (r0 first, the default); with the enclave relay chosen the
// app fetches its quote once, then every message goes as OHTTP to that one origin and nothing else reaches it; the
// answer's panel says which relay carried it; with the relay gone the message is not sent and the error says "The
// enclave relay is not answering" with "Use r0's relay for this session"; one tap, and the next message goes through
// r0's relay and its panel says so. At 1280 and 390 px.
// Usage: node tests/browser/phalarelay.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { acctItem } from './_acct.mjs';
import { showChecks, answerMore } from './_look.mjs';
import { auditOrThrow } from './_audit.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const url = process.argv[2] ?? 'http://127.0.0.1:14175/';
const out = process.argv[3] ?? '/tmp/r0-phalarelay';
const RELAY = 'http://127.0.0.1:18790';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const b = await chromium.launch();
const errors = [], publicAsked = [];
const stack = (cmd) => execFileSync('bash', ['tests/browser/phalarelay-stack.sh', cmd], { stdio: 'inherit' });

for (const [w, h, touch] of [[1280, 860, false], [390, 844, true]]) {
  stack('relay-up');
  const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch });
  // a fresh address for the free credits, on requests to the app only: a cross-origin request with this header would
  // need a preflight the enclave relay rightly refuses (it allows only the headers the app sends)
  const addr = ip(), appOrigin = new URL(url).origin;
  await ctx.route((u) => u.origin === appOrigin, (r) => r.continue({ headers: { ...r.request().headers(), 'x-forwarded-for': addr } }));
  // REVIEW-D: the relay check also asks a public Base node (mainnet.base.org) for the reads its verdict rests on; here
  // that node is the stack's fake Base node too (the real one has none of these test contracts). Only reads may go there.
  await ctx.route((u) => u.origin === 'https://mainnet.base.org', async (r) => {
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'POST' } });
    const body = r.request().postData() ?? '';
    try { const j = JSON.parse(body); for (const c of [j].flat()) publicAsked.push(c.method); } catch { publicAsked.push('?'); }
    const res = await fetch('http://127.0.0.1:18546/', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    return r.fulfill({ status: res.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: await res.text() });
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(20000);
  p.on('pageerror', (e) => errors.push(String(e)));
  const toRelay = [];
  p.on('request', (r) => { const u = new URL(r.url()); if (u.origin === RELAY) toRelay.push(`${r.method()} ${u.pathname} ${r.headers()['content-type'] ?? ''}`.trim()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
  assert.deepEqual(toRelay, [], 'nothing reaches the enclave relay before it is chosen');

  // Settings: the choice, r0 first and the default
  if (touch) await p.getByLabel('Menu', { exact: true }).click();
  await acctItem(p, 'Settings');
  const sel = p.getByRole('button', { name: /^Relay/ });
  await sel.scrollIntoViewIfNeeded();
  assert.match(await sel.innerText(), /r0/);
  await sel.click();
  assert.deepEqual(await p.getByRole('option').allInnerTexts(), ['r0', 'Enclave at Phala']);
  await p.getByRole('option', { name: 'Enclave at Phala' }).click();
  const dlg = p.getByRole('dialog', { name: 'Settings' });
  const words = dlg.getByText(/r0 deploys this relay in an enclave at Phala Cloud/);
  await words.waitFor();
  assert.match(await words.innerText(), /Our relay can't log your IP address with your chats\. Phala's gateway opens this connection, so Phala's network sees your IP address\. A web page cannot see which certificate it got\. The SDK and the command line can, and they check it\. Opening the app and free credits reach r0 directly/);
  // PHALA-relay2: what r0's delay contract shows, read on Base by the check that runs when the relay is chosen
  await dlg.getByText('Relay code last changed 3 January 2027.').waitFor({ timeout: 30000 });
  const waiting = dlg.locator('.relay-waiting');
  assert.match(await waiting.innerText(), /^New relay code is waiting\. It can start on 5 January, 14:00 UTC\. Transaction Compose diff$/);
  assert.equal(await waiting.getByRole('link', { name: 'Transaction' }).getAttribute('href'), 'https://basescan.org/tx/0x' + 'c4'.repeat(32));
  assert.equal(await waiting.getByRole('link', { name: 'Compose diff' }).getAttribute('href'), 'https://github.com/r0computer/r0/compare/relay-v1...relay-v2');
  await waiting.scrollIntoViewIfNeeded();
  await auditOrThrow(p, `relay setting ${w}`);
  await p.screenshot({ path: `${out}/phalarelay-setting-${w}.png`, caret: 'initial' });
  await p.keyboard.press('Escape');

  // a message through the enclave relay
  const send = async (q) => { await p.locator('textarea').fill(q); await p.locator('.send').click(); await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 }); };
  await send('Hello through the enclave relay');
  await p.getByText(/demo mode/i).last().waitFor({ timeout: 30000 });
  assert.equal(toRelay.filter((x) => x.startsWith('GET /attestation')).length, 1, 'one check before the first message: ' + toRelay.join(' | '));
  assert.ok(toRelay.some((x) => x === 'POST /api/relay message/ohttp-chunked-req'), 'the message went as OHTTP to the enclave relay: ' + toRelay.join(' | '));
  for (const x of toRelay) assert.match(x, /^(GET \/attestation|POST \/api\/relay message\/ohttp-(chunked-)?req|GET \/api\/(config|status|registry|receipts\/batches))$/, 'only OHTTP and public reads reach the relay: ' + x);
  await showChecks(p); // APP-look: More > Show checks
  const used = p.locator('.vpanel .relay-used').last();
  await used.waitFor();
  assert.equal(await used.innerText(), 'Relay: Enclave relay at Phala Cloud (r0 deploys it; its code hash is approved on Base).');
  // PHALA-relay2: the same delay contract lines in the answer's panel
  const panel = p.locator('.vpanel').last();
  await panel.getByText('Relay code last changed 3 January 2027.').waitFor();
  assert.match(await panel.locator('.relay-waiting').innerText(), /^New relay code is waiting\. It can start on 5 January, 14:00 UTC\. Transaction Compose diff$/);
  await panel.locator('.relay-waiting').scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${out}/phalarelay-panel-${w}.png`, caret: 'initial' });
  // APP-look: More > Hide checks. The row is brought into view first: a menu closes when the list scrolls under it.
  await p.locator('.msg.assistant').last().locator('.answer-row').scrollIntoViewIfNeeded(); await p.waitForTimeout(200);
  await (await answerMore(p)).getByRole('menuitem', { name: 'Hide checks' }).click();
  await p.locator('.vpanel').waitFor({ state: 'detached' });

  // the relay goes away: nothing is sent elsewhere, plain words and the one-tap choice
  stack('relay-down');
  const before = toRelay.length;
  await send('Is anyone there?');
  const err = p.locator('.error[role="alert"]').last();
  await err.waitFor({ timeout: 30000 });
  assert.match(await err.innerText(), /^The enclave relay is not answering/);
  const once = err.getByRole('button', { name: "Use r0's relay for this session" });
  await once.waitFor();
  assert.ok(toRelay.length > before, 'it tried the enclave relay');
  await err.scrollIntoViewIfNeeded();
  await auditOrThrow(p, `relay down ${w}`);
  await p.screenshot({ path: `${out}/phalarelay-down-${w}.png`, caret: 'initial' });
  await once.click();
  await err.getByText("This session uses r0's relay. Send the message again.").waitFor();
  const n = toRelay.length;
  await send('Now through r0');
  await p.getByText(/demo mode/i).last().waitFor({ timeout: 30000 });
  assert.equal(toRelay.length, n, 'after the tap nothing goes to the enclave relay');
  await showChecks(p); // APP-look: More > Show checks
  assert.equal(await p.locator('.vpanel .relay-used').last().innerText(), "Relay: r0's relay (r0 sees your IP address, not the message).");
  await ctx.close();
}
await b.close();
if (errors.length) { console.log('FAIL page errors', errors); process.exit(1); }
// REVIEW-D: the public node was asked, and only for reads (eth_call, eth_getCode)
if (!publicAsked.length) { console.log('FAIL the relay check never asked the public Base node'); process.exit(1); }
if (publicAsked.some((m) => m !== 'eth_call' && m !== 'eth_getCode')) { console.log('FAIL public Base node asked for', [...new Set(publicAsked)]); process.exit(1); }
console.log('PASS phalarelay', JSON.stringify({ publicNode: [...new Set(publicAsked)], publicReads: publicAsked.length }));
