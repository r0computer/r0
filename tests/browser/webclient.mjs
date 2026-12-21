// X3e (demo stack): the r0 client in a web page of another website, as one file (dist/cli/r0-browser.mjs, built here).
// The page is on http://localhost, r0's API on http://127.0.0.1: a different site for the browser. The page has a strict
// CSP. Checks: the enclave check, a plain and a streamed answer with a receipt, credits in localStorage, a receipt check,
// the free tier refused (by the client and, for a page that tries anyway, by the server), other routes unreadable.
// usage: node tests/browser/webclient.mjs <GATEWAY url, e.g. http://127.0.0.1:18789/> <out dir>
// (the gateway itself: the demo's preview server adds its own CORS headers for localhost, which would hide r0's)
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const api = (process.argv[2] ?? 'http://127.0.0.1:18787/').replace(/\/$/, ''), out = process.argv[3] ?? '/tmp/r0-webclient';
fs.mkdirSync(out, { recursive: true });
const root = new URL('../..', import.meta.url).pathname;
const sdk = path.join(out, 'r0-browser.mjs'), credits = path.join(out, 'credits.mjs');
execFileSync('node', ['scripts/bundle-node.mjs', 'packages/cli/src/browser.ts', sdk, '--browser'], { cwd: root });
execFileSync('node', ['scripts/bundle-node.mjs', 'packages/attest/src/credits.ts', credits, '--all'], { cwd: root });
// credits for the page, made by a program (this test), which may use the demo's free tier
const { prepareToken } = await import(credits);
// its own address per run; not in Chromium, where a header added by the test would need r0's permission (CORS preflight)
const ip = browserName === 'chromium' ? {} : { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` };
const b64 = (u) => Buffer.from(u).toString('base64url'), un = (s) => new Uint8Array(Buffer.from(s, 'base64url'));
const cfg = await (await fetch(api + '/config')).json();
const pend = await Promise.all(Array.from({ length: 5 }, () => prepareToken(un(cfg.issuerKey))));
const free = await (await fetch(api + '/credits/free', { method: 'POST', headers: { 'content-type': 'application/json', ...ip }, body: JSON.stringify({ requests: pend.map((t) => b64(t.request)) }) })).json();
assert.ok(free.responses, 'credits for the test: ' + JSON.stringify(free));
const tokens = await Promise.all(pend.map((t, i) => t.finalize(un(free.responses[i]))));
const page = http.createServer((q, s) => {
  if (q.url === '/r0-browser.mjs') { s.setHeader('content-type', 'text/javascript'); s.end(fs.readFileSync(sdk)); return; }
  if (q.url !== '/') { s.statusCode = 404; s.end(); return; }
  s.setHeader('content-type', 'text/html'); s.setHeader('content-security-policy', `default-src 'none'; script-src 'self'; connect-src ${new URL(api).origin}`);
  s.end('<!doctype html><meta charset=utf-8><title>Another website</title><p>shop');
});
await new Promise((ok) => page.listen(0, 'localhost', ok));
const site = `http://localhost:${page.address().port}/`;
const b = await chromium.launch(); const ctx = await b.newContext({ extraHTTPHeaders: ip }); const p = await ctx.newPage();
const errors = [], csp = []; p.on('pageerror', (e) => errors.push(String(e))); p.on('console', (m) => { if (/Content.Security.Policy/i.test(m.text())) csp.push(m.text().slice(0, 200)); });
p.setDefaultTimeout(30000);
await p.goto(site);
const r = await p.evaluate(async ({ api, tokens }) => {
  const { R0, R0Error } = await import('/r0-browser.mjs');
  localStorage.setItem('shop-r0', JSON.stringify({ tokens }));
  const creditsStore = { load: () => localStorage.getItem('shop-r0'), save: (t) => localStorage.setItem('shop-r0', t) };
  const wallet = { address: '0x' + '11'.repeat(20), signTypedData: async () => { throw new Error('the wallet was asked, but there were credits'); } };
  const r0 = new R0({ wallet, creditsStore, api }), left = () => JSON.parse(localStorage.getItem('shop-r0')).tokens.length;
  const o = {}, messages = [{ role: 'user', content: 'What is a receipt?' }];
  o.models = (await r0.models.list()).data.length;
  const v = await r0.models.verify((await r0.models.list()).data[0].id); o.verify = v.state; o.failed = v.checks.filter((c) => c.status === 'fail').map((c) => c.label);
  const res = await r0.chat.completions.create({ messages }); o.answer = res.choices[0].message.content.length; o.left1 = left();
  o.receipt = !!res.r0.receipt?.receiptHash;
  let text = '', last, n = 0; for await (const c of await r0.chat.completions.create({ messages, stream: true })) { text += c.choices[0].delta.content ?? ''; last = c; n++; }
  o.chunks = n; o.same = last.r0.receipt.content.answer === text; o.left2 = left();
  const rc = await r0.receipts.verify(res.r0.receipt); o.receiptFails = (rc.checks ?? rc).filter((c) => c.status === 'fail').map((c) => c.label);
  try { new R0({ free: true, api }); o.free = 'allowed'; } catch (e) { o.free = e instanceof R0Error && /free tier/.test(e.message); }
  // a page that tries without the client: sent as a form-like POST, answer unreadable
  o.raw = await fetch(api + '/credits/free', { method: 'POST', body: JSON.stringify({ requests: ['x'] }) }).then(() => 'readable', () => 'blocked');
  o.status = await fetch(api + '/status').then(() => 'readable', () => 'blocked');
  return o;
}, { api, tokens });
// the attempt above did not count: a program at the same address still gets what is left
const again = await (await fetch(api + '/credits/free', { method: 'POST', headers: { 'content-type': 'application/json', ...ip }, body: JSON.stringify({ requests: [b64((await prepareToken(un(cfg.issuerKey))).request)] }) })).json();
r.counted = free.remaining - again.remaining;
console.log(JSON.stringify({ browser: browserName, bytes: fs.statSync(sdk).size, ...r, csp, errors }));
assert.ok(r.models > 0); assert.match(r.verify, /demo|verified/); assert.deepEqual(r.failed, []);
assert.ok(r.answer > 5 && r.receipt && r.chunks > 2 && r.same, 'answers with receipts');
assert.equal(r.left1, 4); assert.equal(r.left2, 3); assert.deepEqual(r.receiptFails, []);
assert.equal(r.free, true); assert.equal(r.raw, 'blocked'); assert.equal(r.status, 'blocked'); assert.equal(r.counted, 1, 'only the program\'s own request counted');
assert.deepEqual(errors, []);
await b.close(); page.close();
