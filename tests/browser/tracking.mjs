// "Tracking conversations" check (item 117). Records every request of an ordinary session, the way the 2026 study of
// AI chat apps did (arXiv 2604.27438), and asserts what r0 promises:
//  - only r0's own origin is contacted (plus the chain RPC named in the CSP, if the app uses it);
//  - no cookie is set, no request carries one;
//  - no request URL, header or body holds the prompt, the chat title or the chat id, in plain, URL or base64 form;
//  - the page title never changes with chat content;
//  - every request that carries a message goes through the relay as an Oblivious HTTP ciphertext.
// Demo stack:  node tests/browser/tracking.mjs http://127.0.0.1:14173/ [outDir]
// Production:  node tests/browser/tracking.mjs https://app.r0.computer/ [outDir] --no-send
//   (--no-send types the prompt, opens every screen and stops before sending, so no model request is made.)
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : '/tmp/r0-tracking';
const noSend = process.argv.includes('--no-send');
fs.mkdirSync(out, { recursive: true });
const origin = new URL(url).origin;
// PHALA-relay: the enclave relay is the one other origin allowed (--relay-origin URL, the build's VITE_R0_ENCLAVE_RELAY):
// OHTTP posts to /api/relay, its quote (/attestation) and the public reads; nothing else, no other bodies.
const ri = process.argv.indexOf('--relay-origin');
const RELAY_ORIGIN = ri > 0 ? new URL(process.argv[ri + 1]).origin : '';
// REVIEW-D: in such a build the page also compares r0's Base answers with the public Base node (eth_call, eth_getCode).
const CHAIN_RPC = RELAY_ORIGIN ? 'https://mainnet.base.org' : '';
const RELAY_PATHS = /^\/(attestation|api\/relay|api\/(config|status|registry|receipts\/batches))$/;

// Markers that can only come from what the user typed. One looks like a word, one like an e-mail, one like a number.
const tag = Math.random().toString(36).slice(2, 8);
const SECRET_WORD = `quokkamarmalade${tag}`;
const SECRET_MAIL = `tracker.probe.${tag}@example.org`;
const prompt = `Plan a surprise for ${SECRET_WORD}, reply to ${SECRET_MAIL} and keep it short.`;

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 820 }, extraHTTPHeaders: origin.startsWith('http://127.') ? { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } : {} });
// Review 120: the service worker runs on the local stack too (production registers it anyway), and anything the page
// tried and the security policy stopped is recorded: a blocked request never fires, so it would not be seen otherwise.
await ctx.addInitScript(() => {
  if (location.hostname === '127.0.0.1') localStorage.setItem('r0-sw-local', '1');
  window.__r0blocked = [];
  addEventListener('securitypolicyviolation', (e) => window.__r0blocked.push(`${e.effectiveDirective} ${e.blockedURI}`), true);
});
const p = await ctx.newPage();
const blocked = [];
const sockets = [];
p.on('console', (m) => { if (/Refused to (connect|load|send|frame)|violates the following Content Security Policy/i.test(m.text())) blocked.push(m.text().slice(0, 160)); });
p.on('websocket', (w) => sockets.push(w.url()));
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
const reqs = [];
const setCookies = [];
ctx.on('request', (r) => reqs.push(r));
ctx.on('response', async (r) => { try { const h = await r.allHeaders(); if (h['set-cookie']) setCookies.push(r.url()); } catch { /* gone */ } });
const titles = new Set();
const OHTTP = /^message\/ohttp(-chunked)?-req/;
const relayPosts = () => reqs.filter((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/relay' && OHTTP.test(r.headers()['content-type'] ?? '')).length;
const sentPosts = [];
const noteTitle = async () => titles.add(await p.title());

await p.goto(url);
await noteTitle();
// Onboarding, screen by screen, when it is shown.
// APP-look: exact names, so the set-up screen's "Start without a lock" (clicked below) is not taken for an intro step
for (let i = 0; i < 6 && await p.getByRole('button', { name: /^(Next|Continue|Start)$/ }).count(); i++) {
  await p.getByRole('button', { name: /^(Next|Continue|Start)$/ }).first().click(); await noteTitle();
}
if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
// the check result: the demo badge's words, or (APP-look, a real stack) the line's label, which carries the words
await p.getByText(/Demo mode: not private/).or(p.locator('.line-btn[aria-label*="Verified"], .line-btn[aria-label*="Partly"]')).first().waitFor({ timeout: 60000 });
await noteTitle();
await p.locator('textarea').fill(prompt);
await noteTitle();
let chatTitle = null;
if (!noSend) {
  const relayBefore = relayPosts();
  await p.locator('.send').click();
  // The prompt guard stops the e-mail first (nothing has left the page yet); the user sends anyway.
  await p.locator('.guard').waitFor({ timeout: 10000 });
  await p.getByRole('button', { name: 'Send anyway' }).click();
  await p.locator('.msg.assistant').first().waitFor({ timeout: 60000 });
  await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  await p.locator('.meta').first().waitFor({ timeout: 60000 });
  await noteTitle();
  sentPosts.push(relayPosts() - relayBefore);
  const relayBefore2 = relayPosts();
  // A second message in the same chat.
  await p.locator('textarea').fill(`And one more thing about ${SECRET_WORD}.`);
  await p.locator('.send').click();
  await p.locator('.msg.assistant').nth(1).waitFor({ timeout: 60000 });
  await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  await noteTitle();
  sentPosts.push(relayPosts() - relayBefore2);
  // The verification panel of the last answer.
  const link = p.locator('.meta button.link').last();
  if (await link.count()) { await link.click(); await p.waitForTimeout(800); await noteTitle(); await p.keyboard.press('Escape'); }
  chatTitle = await p.evaluate(() => document.querySelector('button.hist[aria-current="page"] > span:first-child')?.textContent.trim() ?? null);
}
// The badge panel, search, settings, how it works, verify page.
await p.locator('.badge, .line-btn').first().click(); await p.waitForTimeout(500); await noteTitle(); await p.keyboard.press('Escape');
// SA-routes: every screen the app has, also the unlisted ones and the card/share readers (their sample or index views).
// Those pages have their own fixed title (never content); the chat's title must be back after them.
const PAGE_TITLES = new Set(['Launch card · r0', 'Track card · r0']);
const pageTitle = async () => { const t = await p.title(); if (!PAGE_TITLES.has(t)) titles.add(t); };
for (const h of ['#/settings', '#/how', '#/verify', '#/integrity', '#/status', '#/intro', '#/launch', '#/lc/sample', '#/track', '#/']) { await p.goto(url + h); await p.waitForTimeout(h === '#/status' || h === '#/integrity' ? 3000 : 1200); await pageTitle(); }
// Leaving the launch planner inside the app (no reload) gives the chat its own title back.
await p.evaluate(() => { location.hash = '#/launch'; }); await p.waitForTimeout(1500);
const onLaunch = await p.title();
await p.evaluate(() => { location.hash = '#/'; }); await p.waitForTimeout(800);
const afterLaunch = await p.title();
await noteTitle();
const search = p.locator('input[type=search]').first();
if (await search.count()) { await search.fill(SECRET_WORD); await p.waitForTimeout(800); await noteTitle(); await search.fill(''); }
await p.waitForTimeout(1500);
await p.screenshot({ path: out + '/tracking-end.png' });

// What the browser kept as cookies, and the chat ids the app holds (never sent in the clear).
const cookies = await ctx.cookies();
const chatIds = await p.evaluate(() => new Promise((res) => {
  // The vault's record names are 'chat:<id>' (the records themselves are sealed). Open the existing database read-only.
  const r = indexedDB.open('r0-vault');
  r.onerror = () => res([]);
  r.onsuccess = () => {
    const db = r.result;
    if (!db.objectStoreNames.contains('kv')) { db.close(); res([]); return; }
    const q = db.transaction('kv', 'readonly').objectStore('kv').getAllKeys();
    q.onsuccess = () => { db.close(); res(q.result.map(String).filter((k) => k.startsWith('chat:')).map((k) => k.slice(5))); };
    q.onerror = () => { db.close(); res([]); };
  };
}));

// Every form a value could take on the wire.
const forms = (s) => {
  const e = new TextEncoder().encode(s);
  const b64 = Buffer.from(e).toString('base64').replace(/=+$/, '');
  return [s, s.toLowerCase(), encodeURIComponent(s), encodeURIComponent(s).replace(/%20/g, '+'), b64, b64.replace(/\+/g, '-').replace(/\//g, '_'), Buffer.from(e).toString('hex')]
    // base64 of a substring depends on its alignment; also look for the middle part of each alignment.
    .concat([0, 1, 2].map((o) => Buffer.from(e.slice(o)).toString('base64').slice(2, -4)).filter((x) => x.length >= 12));
};
const needles = [];
for (const [what, v] of [['prompt word', SECRET_WORD], ['prompt e-mail', SECRET_MAIL], ['chat title', chatTitle && chatTitle.length >= 6 ? chatTitle : null], ...chatIds.map((id) => ['chat id', id])]) {
  if (v) for (const f of forms(v)) needles.push([what, f]);
}
// A chat id is 8 random bytes in hex: also look for it in upper case and as raw bytes (base64, base64url, binary).
for (const id of chatIds) {
  needles.push(['chat id', id.toUpperCase()]);
  if (/^[0-9a-f]{16}$/.test(id)) { const raw = Buffer.from(id, 'hex'); needles.push(['chat id', raw.toString('base64').replace(/=+$/, '')], ['chat id', raw.toString('base64url')], ['chat id', raw.toString('latin1')]); }
}

// Self-check: the search must catch the prompt when it is sent whole, URL-encoded or in base64 at any alignment.
for (const pre of ['', 'x', 'xy']) {
  const whole = pre + prompt;
  for (const enc of [whole, encodeURIComponent(whole), Buffer.from(whole).toString('base64'), Buffer.from(whole).toString('base64url')]) {
    assert.ok(needles.some(([w, n]) => w === 'prompt word' && enc.includes(n)), 'needle search misses an encoding');
  }
}
const problems = [];
const summary = { total: reqs.length, byKind: {} };
for (const r of reqs) {
  const u = new URL(r.url());
  const kind = u.protocol === 'data:' || u.protocol === 'blob:' ? u.protocol : u.origin === origin ? 'own' : CHAIN_RPC && u.origin === CHAIN_RPC ? 'chain' : RELAY_ORIGIN && u.origin === RELAY_ORIGIN ? 'relay' : 'other';
  summary.byKind[kind] = (summary.byKind[kind] ?? 0) + 1;
  if (kind === 'other') problems.push(`third party contacted: ${u.origin}`);
  if (kind === 'data:' || kind === 'blob:') continue;
  const h = await r.allHeaders();
  if (h.cookie) problems.push(`cookie sent to ${u.pathname}`);
  // Same-origin font loads from the stylesheet carry a Referer (CSS has its own referrer policy); it never holds the
  // fragment, and the needle search below covers it. A Referer to anyone else is a problem.
  if (h.referer && kind !== 'own') problems.push(`referer sent to ${u.origin}`);
  const body = r.postDataBuffer();
  const text = [r.url(), JSON.stringify(h), body ? body.toString('latin1') : ''].join('\n');
  for (const [what, n] of needles) if (text.includes(n)) problems.push(`${what} found in a request to ${u.pathname}`);
  if (kind === 'chain') {
    let m = '';
    try { m = JSON.parse(body ? body.toString('utf8') : '').method; } catch {}
    if (m !== 'eth_call' && m !== 'eth_getCode') problems.push(`public Base node asked for ${m || 'something other than a read'}`);
  }
  if (kind === 'relay') {
    if (!RELAY_PATHS.test(u.pathname)) problems.push(`enclave relay asked for ${u.pathname}`);
    const ct = (h['content-type'] ?? '').toLowerCase();
    if (body && body.length && !(u.pathname === '/api/relay' && OHTTP.test(ct))) problems.push(`non-OHTTP body to the enclave relay ${u.pathname} (${ct || 'no type'})`);
  }
  if (kind === 'own' && body && body.length) {
    const ct = (h['content-type'] ?? '').toLowerCase();
    // What may leave the page outside OHTTP (review 120: exact paths): free credits and buying credits (blinded tokens,
    // no message; buying also carries the paying wallet's payment signature, which is not linked to chats).
    // SA-upgrade (2026-12-24): the free Shielded trial asks for its blinded tokens the same way (direct: the address
    // is the daily counter); its body may hold nothing but { requests: [base64url, ...] }.
    const trialOk = u.pathname === '/api/credits/shielded-trial' && (() => { try { const j = JSON.parse(body.toString('utf8')); return Object.keys(j).join() === 'requests' && Array.isArray(j.requests) && j.requests.length > 0 && j.requests.every((x) => typeof x === 'string' && /^[A-Za-z0-9_-]+$/.test(x)); } catch { return false; } })();
    if (u.pathname === '/api/credits/shielded-trial' && !trialOk) problems.push('unexpected body to /api/credits/shielded-trial');
    const plainOk = /^\/api\/credits\/(free|buy)$/.test(u.pathname) || trialOk;
    if (!OHTTP.test(ct) && !plainOk) problems.push(`non-OHTTP body to ${u.pathname} (${ct || 'no type'})`);
  }
}
if (cookies.length) problems.push(`cookies set: ${cookies.map((c) => c.name).join(', ')}`);
if (setCookies.length) problems.push(`Set-Cookie answered by ${setCookies.length} responses`);
if (titles.size !== 1) problems.push(`page title changed: ${[...titles].join(' | ')}`);
if (onLaunch !== 'Launch card · r0' || PAGE_TITLES.has(afterLaunch)) problems.push(`title after the launch planner: ${onLaunch} -> ${afterLaunch}`);
for (const t of titles) if (t.includes(SECRET_WORD) || (chatTitle && t.includes(chatTitle))) problems.push('chat text in page title');
if (!noSend && !chatTitle) problems.push('chat title not found in the history list');
if (!noSend && !chatIds.length) problems.push('no chat id found in the vault');
summary.ohttpPosts = relayPosts();
summary.relayPostsPerMessage = sentPosts;
if (!noSend && (sentPosts.length !== 2 || sentPosts.some((n) => n < 1))) problems.push(`expected each message as an OHTTP post to the relay, saw ${JSON.stringify(sentPosts)}`);
summary.serviceWorkerRequests = reqs.filter((r) => r.serviceWorker()).length;
summary.serviceWorker = await p.evaluate(() => navigator.serviceWorker?.controller ? 'controlling' : navigator.serviceWorker ? 'not controlling' : 'none');
if (summary.serviceWorker !== 'controlling') problems.push('the service worker was not running, so its requests were not part of the check');
const pageBlocked = await p.evaluate(() => window.__r0blocked ?? []);
for (const x of [...new Set([...pageBlocked, ...blocked])]) problems.push(`the page tried something the security policy blocked: ${x}`);
for (const w of sockets) problems.push(`WebSocket opened: ${new URL(w).origin}`);

const result = { url: origin, noSend, ...summary, titles: [...titles], cookies: cookies.length, chatIdsChecked: chatIds.length, chatTitleChecked: !!chatTitle, needles: needles.length, problems, errors };
fs.writeFileSync(out + '/tracking.json', JSON.stringify(result, null, 1));
console.log(JSON.stringify(result));
await b.close();
assert.deepEqual(problems, []);
assert.deepEqual(errors, []);
