// E2E (tests/browser/shieldseal-stack.sh start): PHALA-shield part 1. With a forwarder build in /config, a Shielded
// message is sealed on the device to the forwarder enclave (simulated here, accepted only because the stack is in demo
// mode): the device checks the key log and the forwarder's document first, r0's gateway passes ciphertext on, and the
// answer carries a signed "Shielded record" that this device checks. With the forwarder down, nothing is sent and the
// trial message is not used.
// Usage: node tests/browser/shieldseal.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { auditOrThrow } from './_audit.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const url = process.argv[2] ?? 'http://127.0.0.1:14176/';
const out = process.argv[3] ?? '/tmp/r0-shieldseal';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const b = await chromium.launch();
const errors = [];
const shot = (p, name) => p.screenshot({ path: `${out}/${name}.png`, caret: 'initial' });

async function start(w, h, touch) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error' && !/status of 50[23]/.test(m.text())) errors.push(m.text()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 30000 });
  await p.locator('.model-btn').click();
  await p.getByRole('tab', { name: 'Shielded' }).click(); // APP-look: the list has a Verified and a Shielded half
  await p.locator('.sh-opt').filter({ hasText: 'Shielded demo (simulated)' }).click();
  await p.locator('.bigline.k-shield, .miniline.k-shield').waitFor(); // APP-look: the line in its Shielded state (was the Shielded badge)
  return { ctx, p };
}
async function send(p, text) {
  await p.locator('textarea').fill(text);
  await p.locator('.send').click();
  const pv = p.locator('#shield-preview');
  await pv.waitFor().catch(() => {});
  if (await pv.count()) await pv.getByRole('button', { name: /^(Accept and send|Send as shown)$/ }).click();
}

for (const [w, h, touch] of [[1280, 860, false], [390, 844, true]]) {
  const { ctx, p } = await start(w, h, touch);
  await send(p, 'Please greet my colleague Anna Keller.');
  const ans = p.locator('.msg.assistant').last();
  await ans.getByText(/Sealed echo:/).waitFor({ timeout: 30000 });
  assert.match(await ans.innerText(), /Anna Keller/, 'the name comes back on the device');
  // APP-look: the Shielded note and record of an answer are in its "No receipt" sheet (answer row)
  await ans.getByRole('button', { name: 'No receipt. Why' }).click();
  const sheet = p.getByRole('dialog');
  assert.match(await sheet.locator('.sh-note').innerText(), /Sent sealed through r0's forwarder enclave/);
  const rec = sheet.locator('.sh-record');
  await rec.waitFor();
  assert.ok(await rec.evaluate((e) => e.classList.contains('ok')), 'record check failed');
  await rec.locator('.sh-record-toggle').click();
  const body = await rec.locator('.sh-record-body').innerText();
  assert.match(body, /This text went to the provider and this answer came back, unchanged, at this time\./);
  assert.match(body, /It does not prove which model wrote the answer/);
  assert.match(body, /model as reported "r0-demo\/shielded-sim-20260101"|model as reported ".*-20260101"/);
  assert.equal(await rec.locator('li.fail').count(), 0);
  assert.ok(await rec.locator('li.pass').count() >= 6, 'too few record checks passed');
  if (w === 1280) {
    const [dl] = await Promise.all([p.waitForEvent('download'), rec.getByRole('button', { name: 'Download record' }).click()]);
    await dl.saveAs(`${out}/record.json`);
  }
  await rec.scrollIntoViewIfNeeded();
  await shot(p, `record-${w}`);
  await auditOrThrow(p, `shielded record ${w}`);
  const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(over <= 0, `page wider than the screen by ${over}px`);
  await ctx.close();
}

// r0's gateway never saw the text: neither the name nor the placeholder text is in its log
const gwLog = fs.readFileSync('/tmp/r0t-gw-14176.log', 'utf8');
assert.ok(!gwLog.includes('Anna') && !gwLog.includes('greet my colleague'), 'the gateway log holds the text');

// the downloaded record checks with the command line: signature, the build in the key log, not in a batch yet
const file = JSON.parse(fs.readFileSync(`${out}/record.json`, 'utf8'));
assert.match(file.salt, /^[0-9a-f]{64}$/);
let cli = '';
try { cli = execFileSync('node', ['dist/cli/r0.mjs', 'verify', `${out}/record.json`, '--api', new URL('api', url).toString().replace(/\/$/, '')], { encoding: 'utf8' }); } catch (e) { cli = String(e.stdout ?? '') + String(e.stderr ?? ''); }
assert.match(cli, /\[ ok \] Signed by the forwarder's enclave key/, cli);
assert.match(cli, /\[ ok \] The forwarder's code is one r0 published/, cli);
assert.match(cli, /not in a batch on the chain yet \(batches usually go out within a minute\)/, cli);
assert.match(cli, /It does not prove which model wrote the answer/, cli);

// forwarder down: nothing is sent, plain words, the trial message is kept
execFileSync('bash', ['-c', 'kill "$(cat /tmp/r0t-seal-fw.pid)"; rm -f /tmp/r0t-seal-fw.pid; sleep 0.5']);
{
  const { ctx, p } = await start(1280, 860, false);
  await send(p, 'Please greet my colleague Anna Keller.');
  const ans = p.locator('.msg.assistant').last();
  await ans.locator('.error').filter({ hasText: /Nothing was sent: this device could not check the Shielded forwarder enclave/ }).waitFor({ timeout: 30000 });
  await shot(p, 'refused');
  await auditOrThrow(p, 'sealed refused');
  await ctx.close();
}
await b.close();
assert.deepEqual(errors.filter((e) => !/favicon|net::ERR/.test(e)), [], 'page errors');
console.log('shieldseal: ok');
