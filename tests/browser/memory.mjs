// E2E (demo stack): U-memory. Notes are written in Settings > Memory (encrypted in the vault, never in plain storage),
// the notes that match a chat's first question reach the simulated enclave in one block and show in the chat and in
// the answer's check panel; "Remember this" saves only after the user confirms the text; leave out, off, incognito,
// delete and delete all. Usage: node tests/browser/memory.mjs <appUrl> <outDir>
import { showChecks, ownActions, setTool, closeTools } from './_look.mjs';
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { settingsPage } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-memory';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const LISBON = 'I live in Lisbon and use metric units.';
const DOG = 'My dog is called Rex.';
const REACHED = 'Memory notes that reached the simulated model:';
const b = await chromium.launch();
const errors = [];
const shot = (p, name) => p.screenshot({ path: `${out}/${name}.png`, caret: 'initial' });

const ctx = await b.newContext({ viewport: { width: 1280, height: 820 }, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
const p = await ctx.newPage();
p.setDefaultTimeout(10000);
p.on('pageerror', (e) => errors.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
p.on('dialog', (d) => d.accept());
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 30000 }).catch(() => {});

const idle = () => p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
const plainStorage = () => p.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
const vaultRaw = () => p.evaluate(() => new Promise((res) => {
  const o = indexedDB.open('r0-vault');
  o.onsuccess = () => { const q = o.result.transaction('kv').objectStore('kv').getAll(); q.onsuccess = () => { o.result.close(); res(JSON.stringify(q.result, (k, v) => (v instanceof ArrayBuffer || ArrayBuffer.isView(v) ? Array.from(new Uint8Array(v.buffer ?? v)).map((x) => String.fromCharCode(x)).join('') : v))); }; };
}));
const sheet = () => p.getByRole('dialog', { name: 'Memory' });
async function openMemory() { await settingsPage(p, 'Memory'); /* APP-look: Settings > Memory */ await p.getByRole('button', { name: 'Manage memory' }).click(); await sheet().waitFor(); }
async function closeSheet() { await p.keyboard.press('Escape'); await p.getByRole('dialog').waitFor({ state: 'detached' }); }
async function ask(text) {
  const n = await p.locator('.msg.assistant').count();
  await p.locator('textarea').fill(text);
  await p.keyboard.press('Enter');
  await p.locator('.msg.assistant').nth(n).waitFor({ timeout: 30000 });
  await idle();
  return p.locator('.msg.assistant').nth(n).innerText();
}
async function newChat() { await p.getByRole('button', { name: 'New chat', exact: true }).first().click(); await p.locator('.bigline').waitFor(); } // APP-look: the empty chat is the big line

// 1. Write two notes in Settings > Memory
await openMemory();
await sheet().getByText('No notes yet.').waitFor();
await shot(p, '41-memory-empty-desktop');
await sheet().getByRole('button', { name: 'New note' }).click();
await sheet().getByRole('button', { name: 'Save note' }).click();
await sheet().getByText('Write the note.').waitFor();
await sheet().getByLabel('Note', { exact: true }).fill('Mail me at cap@example.com');
await sheet().getByText(/looks like it contains an email address/).waitFor(); // prompt guard, on the device
await sheet().getByLabel('Note', { exact: true }).fill(LISBON);
await shot(p, '42-memory-editor-desktop');
await sheet().getByRole('button', { name: 'Save note' }).click();
await sheet().locator('.memory-text').filter({ hasText: LISBON }).waitFor();
await sheet().getByRole('button', { name: 'New note' }).click();
await sheet().getByLabel('Note', { exact: true }).fill(DOG);
await sheet().getByRole('button', { name: 'Save note' }).click();
await sheet().locator('.memory-text').filter({ hasText: DOG }).waitFor();
await shot(p, '43-memory-list-desktop');
await closeSheet();
assert.ok(!(await plainStorage()).includes('Lisbon'), 'note in plain local storage');
assert.ok(!(await vaultRaw()).includes('Lisbon'), 'note stored unencrypted in IndexedDB');

// 2. A chat whose first question matches one note: only that note reaches the enclave
await newChat();
await p.getByText(/Memory is on: notes that match your first question go with it \(2 saved\)/).waitFor();
let a = await ask('Best day trips from Lisbon?');
assert.ok(a.includes(`${REACHED} ${LISBON}`), 'matching note did not reach the enclave: ' + a.slice(-300));
assert.ok(!a.includes('Rex'), 'a note that does not match was sent');
await p.locator('.memory-chip').getByText('1 note').waitFor();
await p.locator('.memory-chip summary').click();
await p.locator('.memory-chip li').filter({ hasText: LISBON }).waitFor();
await showChecks(p); // APP-look: More > Show checks
const row = p.locator('section[aria-label="Checks for this answer"]').last();
await row.getByText(/One note from your memory went with this request/).waitFor();
await row.getByText(`- ${LISBON}`).waitFor();
await shot(p, '44-memory-chat-desktop');

// 3. Later questions keep the chat's notes (picked from the first question only)
a = await ask('And what should Rex eat?');
assert.ok(a.includes(`${REACHED} ${LISBON}`) && !a.includes('Rex.'), 'second message changed the notes: ' + a.slice(-300));

// 4. Leave them out from the next message on (survives a reload)
await p.locator('.memory-chip').getByRole('button', { name: 'Leave them out from the next message on' }).click();
await p.locator('.memory-chip').waitFor({ state: 'detached' });
await p.getByText('Memory notes are left out of this chat from the next message on.').waitFor();
await p.reload();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await p.locator('.msg.assistant').nth(1).waitFor();
assert.equal(await p.locator('.memory-chip').count(), 0, 'notes came back after a reload');
a = await ask('One more thing about Lisbon');
assert.ok(!a.includes(REACHED), 'notes were sent after leaving them out');

// 5. Remember this: the text is offered for editing, nothing is saved before Save
await ownActions(p, p.locator('.msg.user').first()); // APP-look: own-message buttons show on hover
await p.getByRole('button', { name: 'Remember this message' }).first().click();
await sheet().waitFor();
assert.equal(await sheet().getByLabel('Note', { exact: true }).inputValue(), 'Best day trips from Lisbon?');
await sheet().getByText('From your message.').waitFor();
await sheet().getByRole('button', { name: 'Cancel' }).click();
await sheet().locator('.memory-text').filter({ hasText: DOG }).waitFor();
assert.equal(await sheet().locator('.memory-text').count(), 2, 'Remember this saved without Save');
await closeSheet();
await ownActions(p, p.locator('.msg.user').first());
await p.getByRole('button', { name: 'Remember this message' }).first().click();
await sheet().getByLabel('Note', { exact: true }).fill('I prefer trains to buses.');
await sheet().getByRole('button', { name: 'Save note' }).click();
await sheet().getByText('I prefer trains to buses.').waitFor();
await closeSheet();

// 6. Incognito: no notes are sent and nothing can be remembered
await newChat();
await setTool(p, 'Incognito', true); await closeTools(p); // APP-look: Incognito is behind the plus
await p.getByText('Memory is not used in incognito chats.').waitFor();
a = await ask('Trains in Lisbon?');
assert.ok(!a.includes(REACHED), 'notes sent in an incognito chat');
assert.equal(await p.getByRole('button', { name: 'Remember this message' }).count(), 0, 'Remember this in an incognito chat');
await setTool(p, 'Incognito', false); await closeTools(p);

// 7. Off: kept, none sent
await openMemory();
await sheet().getByLabel('Use memory in new chats').uncheck();
await sheet().getByText('Memory is off: your notes are kept, and none is sent.').waitFor();
await closeSheet();
await newChat();
if (await p.locator('.tool-chip').filter({ hasText: 'Incognito' }).count()) { await setTool(p, 'Incognito', false); await closeTools(p); }
a = await ask('Trains from Lisbon to Porto?');
assert.ok(!a.includes(REACHED), 'notes sent while memory is off');
await openMemory();
await sheet().getByLabel('Use memory in new chats').check();
await sheet().getByText('Memory is off: your notes are kept, and none is sent.').waitFor({ state: 'detached' });

// 8. Delete one, then all
await sheet().getByRole('button', { name: /Delete the note: My dog/ }).click();
await sheet().getByText('Note deleted.').waitFor();
assert.equal(await sheet().getByText(DOG).count(), 0);
await sheet().getByRole('button', { name: 'Delete all notes' }).click();
await sheet().getByText('2 notes deleted.').waitFor();
await sheet().getByText('No notes yet.').waitFor();
await closeSheet();

// 9. Phone
await p.setViewportSize({ width: 390, height: 844 });
await openMemory();
await sheet().getByRole('button', { name: 'New note' }).click();
await sheet().getByLabel('Note', { exact: true }).fill(LISBON);
await sheet().getByRole('button', { name: 'Save note' }).click();
await sheet().locator('.memory-text').filter({ hasText: LISBON }).waitFor();
assert.equal(await sheet().getByText('Memory is off').count(), 0, 'memory shows as off after switching it on');
await shot(p, '45-memory-list-phone');
await closeSheet();

const bad = errors.filter((e) => !/favicon|ERR_NETWORK_CHANGED|net::ERR_ABORTED/.test(e));
await b.close();
if (bad.length) { console.error('page errors:', bad); process.exit(1); }
console.log('memory: ok');
