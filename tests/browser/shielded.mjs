// E2E (demo stack started with R0_DEMO_SHIELDED=1): S1c Shielded UI. The picker lists the Shielded model in its own
// section with a grey "Shielded" chip; a message to it first shows "what the provider will see" (placeholders), items
// can be shown and hidden again with a tap, words hidden by hand (also "always", kept in the vault), a sensitive message
// offers a Verified model, and the answer of the simulated provider comes back with the values restored on the device.
// S1d part 2: invite-only; the invite code goes in Settings, each message spends one ticket.
// S1f: Shielded takes only bought Shielded credits (no free tier). The test buys a pack through the gateway's own x402
// route; it stands in for the facilitator (127.0.0.1:18547, settles nothing for real) and the Base Sepolia node
// (127.0.0.1:18545, block height only). Start the stack with
//   R0_DEMO_SHIELDED=1 R0_X402_FACILITATOR=http://127.0.0.1:18547 R0_BASE_RPC=http://127.0.0.1:18545
// Usage: node tests/browser/shielded.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { acctItem, acctCredits, waitCredits, accountPage } from './_acct.mjs';
import { createServer } from 'node:http';
// APP-look: "Shielded is on" is the line in its Shielded state (big on an empty chat, small in the bar), labelled with SHIELDED_LINE
const SH_ON = '.bigline.k-shield, .miniline.k-shield';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-shielded';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const paid = [];
const facServer = createServer((q, s) => { let d = ''; q.on('data', (c) => (d += c)); q.on('end', () => {
  const body = d ? JSON.parse(d) : {};
  const a = q.url.endsWith('/supported') ? { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} }
    : q.url.endsWith('/verify') ? { isValid: true, payer: body.paymentPayload?.payload?.authorization?.from }
    : (paid.push(body.paymentPayload), { success: true, transaction: '0x' + 'ab'.repeat(32), network: 'eip155:84532', payer: body.paymentPayload?.payload?.authorization?.from });
  s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(a)); }); }).listen(18547, '127.0.0.1');
const node = createServer((q, s) => { let d = ''; q.on('data', (c) => (d += c)); q.on('end', () => {
  const one = (c) => ({ jsonrpc: '2.0', id: c.id, ...(c.method === 'eth_blockNumber' ? { result: '0x10' } : c.method === 'eth_chainId' ? { result: '0x14a34' } : { error: { code: -32601, message: 'not here' } }) });
  const j = JSON.parse(d); s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(Array.isArray(j) ? j.map(one) : one(j))); }); }).listen(18545, '127.0.0.1');
const b = await chromium.launch();
const errors = [];
const shot = (p, name) => p.screenshot({ path: `${out}/${name}.png`, caret: 'initial' });

async function open(viewport, touch) {
  const ctx = await b.newContext({ viewport, hasTouch: touch, isMobile: touch, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  return p;
}
const plainStorage = (p) => p.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
const pickShielded = async (p) => {
  await p.locator('.model-btn').click();
  await p.locator('.sh-group').first().waitFor();
  await p.locator('.sh-opt').filter({ hasText: 'Shielded demo (simulated)' }).click();
  await p.locator(SH_ON).waitFor();
};

const p = await open({ width: 1280, height: 860 }, false);
// 0. S1d part 2 and S1-ux: invite-only. Without a code (and no free trial on this stack) the picker marks every Shielded
// model "Invite only" and picking one explains instead; Settings refuses a wrong code and takes the demo stack's code
// (a batch of 10 blind-signed tickets).
await p.locator('.model-btn').click();
await p.locator('.sh-opt').filter({ hasText: 'Shielded demo (simulated)' }).locator('.sh-invonly', { hasText: 'Invite only' }).waitFor();
assert.match(await p.locator('.sh-opt').filter({ hasText: 'Shielded demo (simulated)' }).locator('a.sh-pol', { hasText: 'Usage policy' }).getAttribute('href'), /^https:\/\//); // S1-terms
await p.locator('.sh-opt').filter({ hasText: 'Shielded demo (simulated)' }).click();
await p.getByText('Shielded demo (simulated) is invite only.').first().waitFor();
await p.locator('.picker-pop').getByRole('button', { name: 'Close model list' }).click();
assert.equal(await p.locator(SH_ON).count(), 0, 'an invite-only model was picked');
await acctItem(p, 'Settings');
const inv = p.locator('.sh-invite');
await inv.waitFor();
await inv.locator('#sh-inv-code').fill('r0i-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GG');
await inv.getByRole('button', { name: 'Save' }).click();
await inv.locator('[role=alert]').filter({ hasText: /not known/ }).waitFor();
await inv.locator('#sh-inv-code').fill('r0i-demo-demo-demo-demo-demo-demo-de');
await inv.getByRole('button', { name: 'Save' }).click();
await inv.locator('.sh-inv-n', { hasText: '10 tickets' }).waitFor({ timeout: 20000 });
await inv.scrollIntoViewIfNeeded();
await shot(p, 'shielded-invite-1280');
assert.ok(!(await plainStorage(p)).toUpperCase().includes('DEMO-DEMO'), 'invite code in plain storage');
await p.keyboard.press('Escape');

// 1. the picker: own section, blue chip with a shield, never "Verified"
await p.locator('.model-btn').click();
const row = p.locator('.sh-opt').filter({ hasText: 'Shielded demo (simulated)' });
await row.waitFor();
assert.equal(await row.locator('.hw').innerText(), 'Shielded');
assert.ok(!/verified/i.test(await row.innerText()), 'a Shielded row must not say verified');
const color = await row.locator('.hw').evaluate((e) => getComputedStyle(e).color);
assert.notEqual(color, 'rgb(47, 174, 106)', 'the Shielded chip must not be green');
assert.match(await p.locator('.sh-group').textContent(), /The provider reads the text\. Personal details we detect are swapped on your device first\./);
assert.equal(color, 'rgb(110, 168, 254)', 'S1-look: the Shielded chip is calm blue');
assert.equal(await row.locator('.hw svg').count(), 1, 'S1-look: the chip has a shield icon');
assert.equal(await row.locator('.hw').evaluate((e) => getComputedStyle(e).borderTopStyle), 'solid');
assert.equal(await row.evaluate((e) => getComputedStyle(e).opacity), '1', 'S1-look: Shielded rows do not look disabled');
// S1-look (4): the Shielded chip next to Verified shows only the Shielded section
const chip = p.locator('.picker-filters button', { hasText: /^Shielded$/ });
if (await chip.count()) {
  await chip.click();
  assert.equal(await p.locator('.picker-opt:not(.sh-opt)').count(), 0, 'Shielded filter hides Verified rows');
  assert.ok(await p.locator('.sh-opt').count() >= 1);
  await chip.click();
}
await shot(p, 'shielded-picker-1280');
await row.click();
await p.locator(SH_ON).waitFor();
assert.match(await p.locator('.model-btn').getAttribute('aria-label'), /Shielded/);

// 2. the preview: placeholders, nothing sent yet, the text stays in the box
const MSG = 'Hi, my name is Maria Lopez. Please reply to maria@example.com about the Falcon launch at Northwind Ltd.';
await p.locator('textarea').fill(MSG);
await p.locator('.send').click();
const pv = p.locator('#shield-preview');
await pv.waitFor();
const t1 = await pv.locator('.sh-text').innerText();
for (const tok of ['[PERSON_1]', '[EMAIL_1]', '[COMPANY_1]']) assert.ok(t1.includes(tok), `${tok} in preview: ${t1}`);
assert.ok(!t1.includes('Maria Lopez') && !t1.includes('maria@example.com'), 'values hidden in the preview');
assert.equal(await p.locator('textarea').inputValue(), MSG);
assert.match(await pv.innerText(), /does not catch everything/);
await shot(p, 'shielded-preview-1280');

// 3. tap to show, tap again to hide
await pv.getByRole('button', { name: /name "Maria Lopez" is hidden/ }).click();
assert.ok((await pv.locator('.sh-text').innerText()).includes('Maria Lopez'));
await pv.getByRole('button', { name: /name "Maria Lopez" will be shown/ }).click();
assert.ok(!(await pv.locator('.sh-text').innerText()).includes('Maria Lopez'));

// 4. hide a word by hand, always: kept in the vault, never in plain storage
await pv.getByPlaceholder('Hide another word or name').fill('Falcon');
await pv.getByLabel('Always').check();
await pv.getByRole('button', { name: 'Hide', exact: true }).click();
await pv.locator('.sh-item', { hasText: '[HIDDEN_1]' }).waitFor();
assert.ok(!(await plainStorage(p)).includes('Falcon'), 'always-hide list in plain storage');
assert.match(await pv.locator('[role=status]').innerText(), /^Hidden: a name, an email, a hidden word and a company\./);

// 5. sensitive: offers a Verified model
await p.locator('textarea').fill('My therapist Dr. Anna Berg says my anxiety is worse.');
await pv.locator('.sh-sensitive').waitFor();
await shot(p, 'shielded-sensitive-1280');
await pv.getByRole('button', { name: 'Use a Verified model' }).click();
await pv.waitFor({ state: 'detached' });
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor();
assert.equal(await p.locator(SH_ON).count(), 0);

// 5c. S1f: no Shielded credits yet. The free Verified credits are not taken: nothing is sent, the balance stays. Then a
// Shielded pack is bought in Credits (a payment wallet made on the device, the gateway's x402 route through the relay).
const verifiedBefore = await acctCredits(p);
assert.ok(verifiedBefore > 0, 'free Verified credits at start');
await pickShielded(p);
await p.locator('textarea').fill('hello again');
await p.locator('.send').click(); // S1-ux: nothing to hide and nothing new, but the usage policy is not accepted yet
await pv.waitFor();
// S1-terms: the first Shielded message on this device asks once to follow the maker's usage policy
assert.match(await pv.locator('.sh-policy').innerText(), /Each Shielded model's maker sets rules for its use\. By sending, you agree to follow them: .+\. Asked once on this device\./);
assert.match(await pv.locator('.sh-policy a').getAttribute('href'), /^https:\/\//);
assert.equal(await pv.getByRole('button', { name: 'Send as shown' }).count(), 0);
await shot(p, 'shielded-policy-1280');
await pv.getByRole('button', { name: 'Accept and send' }).click();
assert.equal(await p.evaluate(() => localStorage.getItem('r0-shield-policy-ok')), '1');
await p.locator('.msg.assistant').getByText(/Not enough Shielded credits/).waitFor();
assert.equal(await acctCredits(p), verifiedBefore, 'Verified credits were spent on Shielded');
await accountPage(p, 'Wallet');
await p.getByRole('button', { name: 'Create a wallet' }).click();
await p.locator('.wallet-card').waitFor();
await p.getByRole('button', { name: 'Buy credits' }).click();
const sc = p.locator('.shield-credits');
await sc.waitFor();
await sc.getByText(/You have 0\./).waitFor();
assert.match(await sc.innerText(), /only bought: there is no free tier/);
await sc.locator('.packs button').first().click();
await sc.getByText(/Added 100 Shielded credits/).waitFor({ timeout: 120000 });
await sc.getByText(/You have 100\./).waitFor();
assert.equal(paid.length, 1, 'one payment settled');
assert.equal(await acctCredits(p), verifiedBefore, 'a Shielded purchase changed the Verified balance');
await sc.scrollIntoViewIfNeeded();
await shot(p, 'shielded-credits-1280');
await p.keyboard.press('Escape');

// 5d. U-shieldmemory: a memory note that matches the question is never sent to a Shielded model.
await acctItem(p, 'Settings');
await p.getByRole('button', { name: 'Manage memory' }).click();
const memSheet = p.getByRole('dialog', { name: 'Memory' });
await memSheet.waitFor();
await memSheet.getByRole('button', { name: 'New note' }).click();
await memSheet.getByLabel('Note', { exact: true }).fill('The launch at Northwind is my secret health project');
await memSheet.getByRole('button', { name: 'Save note' }).click();
await memSheet.getByText('The launch at Northwind is my secret health project').waitFor();
await p.keyboard.press('Escape');
await p.getByRole('dialog').waitFor({ state: 'detached' });
await p.getByRole('button', { name: 'New chat', exact: true }).click(); // notes are picked from a chat's first question
await p.locator('.empty .headline').waitFor(); // APP-look: the empty chat's headline (was "What's on your mind?")

// 6. back to Shielded, send as shown. The demo stack's simulated provider answers with what reached it: only
// placeholders, no e-mail address; the device puts the values back into the answer.
await pickShielded(p);
const sent = [];
p.on('request', (r) => { if (r.method() === 'POST') sent.push(r.postDataBuffer() ?? Buffer.alloc(0)); });
await p.locator('textarea').fill(MSG);
await p.locator('.send').click();
await pv.waitFor();
assert.match(await pv.innerText(), /Memory notes are never sent to Shielded models\./);
assert.equal(await pv.locator('.sh-policy').count(), 0); // accepted at 5c
await pv.getByRole('button', { name: 'Send as shown' }).click();
const ans = p.locator('.msg.assistant').filter({ hasText: 'Simulated provider.' }).last();
await ans.getByText(/Reply to Maria Lopez\./).waitFor({ timeout: 30000 });
const said = await ans.innerText();
assert.match(said, /Placeholders I received: \(Maria Lopez, maria@example\.com, Falcon, Northwind Ltd\.\)\./, said);
assert.match(said, /I see no e-mail address or long number\./);
assert.match(said, /No memory notes reached me\./, 'a memory note reached the Shielded provider');
assert.ok(!said.includes('[PERSON_1]') && !said.includes('[EMAIL_1]'), 'placeholders left in the answer');
// APP-look: the Shielded note of an answer is in its "No receipt" sheet (answer row)
await ans.getByRole('button', { name: 'No receipt. Why' }).click();
await p.getByRole('dialog').locator('.sh-note').waitFor();
await p.keyboard.press('Escape'); await p.getByRole('dialog').waitFor({ state: 'detached' });
assert.equal(await p.locator('#shield-preview').count(), 0);
// everything that left the page is relay ciphertext: no value, no placeholder in clear
for (const b of sent) for (const v of ['Maria', 'maria@example.com', 'PERSON_1', 'Northwind']) assert.ok(!b.includes(Buffer.from(v)), `"${v}" in a request body`);
assert.ok(!(await plainStorage(p)).includes('Maria'), 'message text in plain storage');
await shot(p, 'shielded-answer-1280');
// SA-shieldrefresh: reloaded while the gateway has no Shielded list yet (its first seconds after a restart): the chat
// keeps its Shielded model (no "not offered" move to a Verified one) and the tab asks again until the list is back.
let noShielded = 3, cfgReads = 0;
await p.addInitScript(() => localStorage.setItem('r0-shielded-retry-ms', '700'));
await p.route('**/api/config', async (r) => {
  cfgReads++;
  const res = await r.fetch();
  const j = await res.json();
  if (noShielded > 0) { noShielded--; delete j.shielded; }
  await r.fulfill({ response: res, json: j });
});
// the map is stored with the chat: after a reload the next message gets the same placeholders
await p.reload();
for (let i = 0; i < 100 && (noShielded > 0 || cfgReads < 4); i++) await p.waitForTimeout(100);
assert.equal(noShielded, 0, `the Shielded list was not asked for again (${cfgReads} config reads)`);
await p.locator(SH_ON).waitFor({ timeout: 30000 });
assert.equal(await p.locator('.moved-chip').count(), 0, 'the Shielded chat was moved to another model');
await p.unroute('**/api/config');
// S1-ux: nothing new here, so the preview opens only because of the "Always show" setting
await acctItem(p, 'Settings');
await p.getByLabel(/Always show what the provider will see/).check();
await p.keyboard.press('Escape');
await p.getByRole('dialog').waitFor({ state: 'detached' });
await p.locator('textarea').fill('Thanks Maria Lopez, also cc maria@example.com');
await p.locator('.send').click();
await pv.waitFor();
const t2 = await pv.locator('.sh-text').innerText();
assert.ok(t2.includes('[EMAIL_1]') && t2.includes('[PERSON_1]'), `same placeholders after reload: ${t2}`);
// accepted once: no policy line again, the usual button
assert.equal(await pv.locator('.sh-policy').count(), 0);
await pv.getByRole('button', { name: 'Send as shown' }).waitFor();
await pv.getByRole('button', { name: 'Edit' }).click();

// 7. Settings: the always-hide list, remove an entry
await acctItem(p, 'Settings');
const sec = p.locator('.sh-hide');
await sec.waitFor();
await sec.locator('.sh-hide-list li', { hasText: 'Falcon' }).waitFor();
await sec.scrollIntoViewIfNeeded();
await shot(p, 'shielded-settings-1280');
await sec.getByRole('button', { name: 'Stop hiding Falcon' }).click();
await sec.getByText('Nothing yet.').waitFor();
await p.locator('.sh-invite .sh-inv-n', { hasText: '9 tickets' }).waitFor(); // one message, one ticket
assert.equal(await acctCredits(p), verifiedBefore, 'Shielded messages spent Verified credits');
await p.keyboard.press('Escape');

// 8. phone: the preview fits, every item is a 24 px+ target
const q = await open({ width: 390, height: 844 }, true);
await acctItem(q, 'Settings'); // a new device: no invite yet
await q.locator('#sh-inv-code').fill('r0i-demo-demo-demo-demo-demo-demo-de');
await q.locator('.sh-invite').getByRole('button', { name: 'Save' }).click();
await q.locator('.sh-inv-n').waitFor({ timeout: 20000 });
await q.keyboard.press('Escape');
await pickShielded(q);
await q.locator('textarea').fill(MSG);
await q.locator('.send').click();
await q.locator('#shield-preview').waitFor();
const wide = await q.evaluate(() => document.documentElement.scrollWidth);
assert.ok(wide <= 390, `page wider than the phone: ${wide}`);
for (const h of await q.locator('.sh-item').evaluateAll((l) => l.map((e) => e.getBoundingClientRect().height))) assert.ok(h >= 20, `item height ${h}`);
await shot(q, 'shielded-preview-390');

// 9. S1g: bought Shielded credits go into the encrypted backup (own field, own key) and come back on another device,
// as Shielded credits, never as Verified ones.
const pVerified = await acctCredits(p);
await acctItem(p, 'Settings');
await p.getByRole('button', { name: 'Back up (encrypted file)' }).click();
await p.getByRole('button', { name: 'Generate a passphrase' }).click();
const pass = await p.locator('#bk-pass').inputValue();
await p.getByLabel(/Include my \d+ unspent credits? and 99 Shielded credits/).check();
await p.getByRole('button', { name: 'Encrypt backup' }).click();
await p.getByText(/Encrypted backup ready: .*, 99 Shielded credits/).waitFor({ timeout: 60000 });
const dl = p.waitForEvent('download');
await p.getByRole('link', { name: /^Save backup file/ }).click();
const file = `${out}/shielded-backup.r0backup.json`;
await (await dl).saveAs(file);
assert.ok(!fs.readFileSync(file, 'utf8').includes('Maria'), 'plaintext in the backup');
await p.keyboard.press('Escape');
const qVerified = await acctCredits(q);
await acctItem(q, 'Settings');
await q.getByRole('button', { name: 'Restore from a backup' }).click();
await q.getByLabel('Backup file').setInputFiles(file);
await q.locator('#bk-open').fill(pass);
await q.getByRole('button', { name: 'Restore', exact: true }).click();
await q.getByText(/Restored: .*99 Shielded credits/).waitFor({ timeout: 60000 });
await shot(q, 'shielded-restore-390');
await q.keyboard.press('Escape');
await waitCredits(q, { eq: qVerified + pVerified }, 10000); // the Verified ones went to the Verified wallet, nothing more
await acctItem(q, /^Credits/);
await q.locator('.shield-credits').getByText(/You have 99\./).waitFor();
// restoring the same file again adds no Shielded credit twice
await q.keyboard.press('Escape');
await acctItem(q, 'Settings');
await q.getByRole('button', { name: 'Restore from a backup' }).click();
await q.getByLabel('Backup file').setInputFiles(file);
await q.locator('#bk-open').fill(pass);
await q.getByRole('button', { name: 'Restore', exact: true }).click();
await q.getByText(/Restored: 0 chats added/).waitFor({ timeout: 60000 });
assert.ok(!(await q.getByText(/Restored: .*Shielded credit/).count()), 'Shielded credits added twice');

assert.deepEqual(errors.filter((e) => !/Failed to load resource/.test(e)), []);
await b.close();
facServer.close(); node.close();
console.log('shielded: ok');
