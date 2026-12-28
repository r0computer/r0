// X7: agents.r0.computer. Switch (default human, #agent, keyboard), the agent text, the demo (replay of the last real
// run, a live run followed to its end, refusals), links, layout at 320/390/1280 px, nothing asked from other origins.
// Without a URL it serves the build (index.html, /assets/, /agent.md, /llms.txt) and answers the API with fixtures.
// Usage: agents.mjs [url | -] [out dir]   (with a live URL the demo API is the real one and no live run is started)
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
const [given = '-', out] = process.argv.slice(2), live = given !== '-';
const dist = new URL('../../packages/agents/dist/', import.meta.url), TYPE = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', woff2: 'font/woff2', txt: 'text/plain', md: 'text/markdown' };
const server = http.createServer((q, r) => {
  const p = new URL(q.url, 'http://x').pathname;
  const f = p === '/' ? 'index.html' : p === '/agent.md' || p === '/llms.txt' ? p.slice(1) : /^\/assets\/[\w./-]+$/.test(p) && !p.includes('..') ? p.slice(1) : '';
  if (!f || !fs.existsSync(new URL(f, dist))) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': TYPE[f.split('.').pop()] }); r.end(fs.readFileSync(new URL(f, dist)));
});
if (!live) await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const url = live ? given : `http://127.0.0.1:${server.address().port}/`, origin = new URL(url).origin;
if (out) fs.mkdirSync(out, { recursive: true });

const TX = '0x' + 'c4'.repeat(32), HASH = '0x' + 'ab'.repeat(32);
const ok = (id, text, links) => ({ id, state: 'ok', text, ...(links ? { links } : {}) });
const goodRun = (id) => ({ id, startedAt: '2026-12-22T15:00:00Z', endedAt: '2026-12-22T15:00:09Z', ok: true, model: 'Qwen/Qwen3.6-35B-A3B-FP8', answer: 'An enclave keeps data sealed while it is used.\nEven from the host.', receiptHash: HASH, steps: [
  ok('wallet', 'Its own wallet 0x05A3…8E80 holds 4.90 test USDC on Base Sepolia.', [{ text: 'Wallet on Basescan (testnet)', href: 'https://sepolia.basescan.org/address/0x05A3' }]),
  ok('enclave', '9 of 9 checks passed on this computer.'),
  ok('pay', 'Paid 0.10 test USDC for 100 credits with x402.', [{ text: 'Payment on Basescan (testnet)', href: `https://sepolia.basescan.org/tx/${TX}` }, { text: 'bad', href: 'javascript:alert(1)' }]),
  ok('ask', 'Sent, encrypted on this computer to the checked enclave.'),
  ok('answer', 'Answered in 3.1 s.', [{ text: 'How to check a receipt', href: 'https://proof.r0.computer/check' }]),
] });
const api = { state: { network: 'Base Sepolia (testnet)', limit: 5, used: 1, canRun: true, last: goodRun(7), latest: goodRun(7) }, posts: 0, polls: 0 };
const b = await chromium.launch(), errors = [], asked = [];
const open = async (o, hash = '') => {
  const c = await b.newContext({ reducedMotion: 'reduce', ...o }), p = await c.newPage(); p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  p.on('request', (r) => asked.push(r.url()));
  if (!live) await p.route('https://api.r0.computer/v1/demo/agent**', async (r) => {
    const post = r.request().method() === 'POST';
    if (post) { api.posts++; assert.equal(r.request().postData() ?? '', '', 'the page sends no input'); }
    else api.polls++;
    const body = post ? api.onPost() : api.onGet ? api.onGet() : api.state;
    await r.fulfill({ status: body.status ?? 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body.json ?? body) });
  });
  await p.goto(url + hash); return p;
};
const noOverflow = async (p, w) => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth) <= w, `no sideways scroll at ${w}px`);
const shot = (p, name) => out && p.screenshot({ path: `${out}/${name}.png`, fullPage: true, caret: 'initial' });

for (const width of [320, 390, 1280]) {
  const p = await open({ viewport: { width, height: 844 } });
  await p.getByRole('heading', { level: 1, name: /Your agent has secrets\. Give it a model that can't leak them to its host\./ }).waitFor();
  assert.equal(await p.locator('#to-human').getAttribute('aria-current'), 'page');
  assert.ok(!(await p.locator('#agent').isVisible()), 'agent view hidden by default');
  if (!live) {
    await p.locator('#steps li[data-state="ok"]').nth(4).waitFor();
    assert.equal(await p.locator('#answer-text').innerText(), 'An enclave keeps data sealed while it is used.\nEven from the host.');
    assert.match(await p.locator('#run-state').innerText(), /Replay of the last real run, 22 Dec 2026, 15:00 UTC/);
    const links = await p.locator('#steps a').evaluateAll((a) => a.map((x) => x.href));
    assert.deepEqual(links, ['https://sepolia.basescan.org/address/0x05A3', `https://sepolia.basescan.org/tx/${TX}`, 'https://proof.r0.computer/check'], 'only allowed links, javascript: dropped');
    assert.match(await p.locator('#quota').innerText(), /4 of 5 live runs left today/);
  }
  await noOverflow(p, width);
  await shot(p, `agents-human-${width}`);
  await p.context().close();
}

// AGENTS-PAGE: the x402 shelf: four items with price, in/out, a copyable call and a check; payment values named; test network
for (const width of [320, 390, 1280]) {
  const p = await open({ viewport: { width, height: 844 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const shelf = p.locator('section.shelf');
  await shelf.getByRole('heading', { level: 2, name: 'What an agent can buy' }).waitFor();
  assert.equal((await shelf.locator('.tag').textContent()).trim(), 'Base mainnet and test network'); // X402-open (26 Dec): real USDC on Base too
  const items = await shelf.locator('.items > li').evaluateAll((l) => l.map((x) => [x.id, x.querySelector('.price').textContent, x.querySelectorAll('dt').length, x.querySelector('code[id^="ex-"]').textContent, !!x.querySelector('.check code')]));
  assert.deepEqual(items.map((i) => [i[0], i[1]]), [['buy-credits', '0.10 USDC'], ['buy-check', '0.01 USDC'], ['buy-notary', '0.01 USDC'], ['buy-report', '0.05 USDC']]);
  for (const i of items) { assert.equal(i[2], 2, `${i[0]}: what goes in, what comes out`); assert.match(i[3], /^node r0\.mjs /); assert.ok(i[4], `${i[0]}: how to check the result`); }
  assert.equal(await p.locator('#payee').innerText(), '0xd3a062b3753Cda79375A11cb62444FE7aC0890a3');
  const copies = shelf.locator('button[data-copy]');
  assert.equal(await copies.count(), 4);
  for (const box of await copies.evaluateAll((l) => l.map((b) => { const r = b.getBoundingClientRect(); return [r.width, r.height, r.right]; }))) {
    assert.ok(box[0] >= 44 && box[1] >= 44, `copy button at least 44 px (${box})`); assert.ok(box[2] <= width, 'copy button on screen');
  }
  await copies.nth(1).click();
  await p.locator('button[data-copy="ex-check"]', { hasText: /Copied|Selected/ }).waitFor();
  if (width === 1280) assert.equal(await p.evaluate(() => navigator.clipboard.readText()), 'node r0.mjs buy check Qwen/Qwen3.6-35B-A3B-FP8 --key-file wallet.key --out check.json');
  await noOverflow(p, width);
  if (out) await shelf.screenshot({ path: `${out}/agents-shelf-${width}.png`, caret: 'initial' });
  await p.context().close();
}
{
  const q = await open({ viewport: { width: 390, height: 844 }, javaScriptEnabled: false });
  assert.ok(await q.locator('#buy-report').isVisible(), 'the shelf works without JavaScript');
  assert.equal(await q.locator('section.shelf button[data-copy]:visible').count(), 0, 'no dead copy buttons without JavaScript');
  await q.context().close();
}

// keyboard: Tab to the switch, Enter, the agent view gets focus and shows the plain text
{
  const p = await open({ viewport: { width: 390, height: 844 } });
  await p.keyboard.press('Tab'); // skip link
  for (let i = 0; i < 6 && !(await p.evaluate(() => document.activeElement?.id === 'to-agent')); i++) await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(() => document.activeElement?.id), 'to-agent', 'switch reachable by keyboard');
  await p.keyboard.press('Enter');
  await p.locator('#agent-text').waitFor();
  assert.equal(await p.locator('#to-agent').getAttribute('aria-current'), 'page');
  assert.equal(await p.locator('#to-human').getAttribute('aria-current'), null);
  assert.equal(await p.evaluate(() => document.activeElement?.id), 'agent', 'focus moves to the chosen view');
  assert.ok(!(await p.locator('#human').isVisible()));
  const text = await p.locator('#agent-text').innerText(), md = await (await fetch(new URL('/agent.md', url))).text();
  assert.equal(text.replace(/\s+/g, ' ').trim(), md.replace(/\s+/g, ' ').trim(), 'the agent view shows agent.md, word for word');
  assert.ok(text.split('\n').length < md.split('\n').length - 20, 'hard line breaks inside paragraphs are joined on screen (X7-polish)');
  assert.ok(text.includes('Ask your human before you create a wallet, and again before you fund one. Say what it is for and how much it may hold.'), 'a list item reads as one line');
  assert.ok(text.includes('    npm install @r0computer/sdk\n'), 'code lines stay as they are');
  assert.ok(md.includes('Say what it is for and how much it may\n'), 'agent.md itself keeps its line breaks');
  assert.equal(await (await fetch(new URL('/llms.txt', url))).text(), md, 'llms.txt is the same text');
  assert.match(await p.locator('#agent-text').evaluate((e) => getComputedStyle(e).fontFamily), /Plex Mono/);
  await noOverflow(p, 390);
  await shot(p, 'agents-agent-390');
  await p.keyboard.press('Shift+Tab'); // back to the human view the same way
  await p.goBack(); await p.locator('#human').waitFor({ state: 'visible' });
  assert.equal(await p.locator('#to-human').getAttribute('aria-current'), 'page');
  await p.context().close();
}
// #agent directly, and without JavaScript
{
  const p = await open({ viewport: { width: 1280, height: 900 } }, '#agent');
  await p.locator('#agent-text').waitFor();
  assert.ok(!(await p.locator('#human').isVisible()));
  await noOverflow(p, 1280);
  await shot(p, 'agents-agent-1280');
  await p.context().close();
  const q = await open({ viewport: { width: 390, height: 844 }, javaScriptEnabled: false }, '#agent');
  assert.ok(await q.locator('#agent').isVisible() && !(await q.locator('#human').isVisible()), '#agent works without JavaScript');
  await q.context().close();
}

if (!live) {
  // a live run: start, follow while it runs, end on the finished run
  {
    const running = { ...goodRun(8), ok: undefined, endedAt: undefined, answer: undefined, steps: goodRun(8).steps.map((s, i) => (i < 2 ? s : i === 2 ? { id: s.id, state: 'run', text: 'Buying 100 credits' } : { id: s.id, state: 'wait', text: '' })) };
    let n = 0;
    api.onPost = () => ({ status: 202, json: { started: 8, current: running } });
    api.onGet = () => (api.posts && n++ < 2 ? { ...api.state, canRun: false, why: 'running', current: running } : { ...api.state, used: 2, last: goodRun(8), latest: goodRun(8) });
    const p = await open({ viewport: { width: 390, height: 844 } });
    await p.locator('#go-live:not([disabled])').waitFor();
    api.polls = 0;
    await p.locator('#go-live').click();
    await p.getByText(/Live run 8, happening now/).waitFor();
    assert.equal(await p.locator('#steps li[data-state="run"]').count(), 1);
    await shot(p, 'agents-live-390');
    await p.getByText('Live run 8 finished just now.').waitFor({ timeout: 15000 });
    assert.equal(await p.locator('#steps li[data-state="ok"]').count(), 5);
    assert.ok(await p.locator('#answer').isVisible());
    assert.match(await p.locator('#quota').innerText(), /3 of 5 live runs left today/);
    assert.equal(api.posts, 1);
    await p.context().close();
  }
  // refused start (daily cap reached meanwhile), and a state with only a failed try
  {
    api.posts = 0; api.onGet = undefined;
    api.onPost = () => ({ status: 429, json: { error: "Today's 5 live runs are used up. The last run is shown instead.", why: 'daily_limit' } });
    const p = await open({ viewport: { width: 390, height: 844 } });
    await p.locator('#go-live:not([disabled])').click();
    await p.getByText(/live runs are used up/).waitFor();
    await p.context().close();
    const failed = { ...goodRun(1), ok: false, answer: undefined, steps: [{ id: 'wallet', state: 'fail', text: 'Its wallet 0x05A3…8E80 holds 0.00 test USDC, less than one credit pack (0.10), so it stopped.' }, ...['enclave', 'pay', 'ask', 'answer'].map((id) => ({ id, state: 'wait', text: '' }))] };
    api.state = { network: 'Base Sepolia (testnet)', limit: 20, used: 1, canRun: true, latest: failed };
    const q = await open({ viewport: { width: 390, height: 844 } });
    // X7-polish: a failed try is never the first thing a visitor sees; a neutral preview, and no live button yet
    await q.getByText(/The steps the example agent takes\. A recorded run shows here soon\./).waitFor();
    assert.equal(await q.locator('#steps li[data-state="fail"]').count(), 0);
    assert.equal(await q.locator('#steps li[data-state="wait"]').count(), 5);
    assert.ok(!(await q.getByText(/0\.00 test USDC/).count()));
    assert.ok(!(await q.locator('#answer').isVisible()));
    assert.ok(!(await q.locator('#go-live').isVisible()), 'no live button before a run went through');
    assert.ok(!(await q.locator('#replay').isVisible()));
    await shot(q, 'agents-notfunded-390');
    await q.context().close();
    // API down: a plain line, no error thrown
    api.state = { status: 502, json: {} };
    const r = await open({ viewport: { width: 390, height: 844 } });
    await r.getByText(/could not be loaded right now/).waitFor();
    await r.context().close();
  }
}

await b.close(); server.close();
const foreign = asked.filter((u) => { const o = new URL(u).origin; return o !== origin && o !== 'https://api.r0.computer'; });
assert.deepEqual(foreign, [], 'nothing asked from other origins');
assert.deepEqual(errors, [], 'no page errors');
console.log('PASS agents');
