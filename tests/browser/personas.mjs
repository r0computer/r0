// E2E (demo stack): personas. Create one (stored encrypted in the vault, never in plain storage), start a chat
// with it, the simulated enclave confirms it received the instructions, editing the persona later does not change
// the old chat, built-ins work, delete works, it survives a reload. Usage: node tests/browser/personas.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { settingsPage } from './_acct.mjs';
import { tool } from './_look.mjs';
// close Tools from anywhere: in a sub page (Persona) Escape first goes back, so press it until the panel is gone
const closeTools = async (p) => { const t = p.locator('.tools'); if (!(await t.count())) return; for (let i = 0; i < 3 && (await t.count()); i++) { await t.locator('button').first().focus(); await p.keyboard.press('Escape'); await p.waitForTimeout(100); } /* a sub page: Escape goes back first */ await t.waitFor({ state: 'detached' }); };
// APP-look: the persona picker and "Manage personas" are behind the plus (Tools > Persona)
const managePersonas = async (p) => { const inSheet = p.getByRole('dialog').getByRole('button', { name: 'Manage personas' }); if (await inSheet.count()) return inSheet.click(); /* Settings has its own */ await tool(p, 'Persona'); await p.locator('.tools').getByRole('menuitem', { name: 'Manage personas' }).click(); };
const personaLabels = async (p) => { await tool(p, 'Persona'); const l = await p.locator('.tools [role=menuitemradio] .tools-label').evaluateAll((es) => es.map((e) => e.firstChild?.textContent?.trim() ?? '')); await closeTools(p); return l; };
const pickPersona = async (p, name) => { await tool(p, 'Persona'); await p.locator('.tools [role=menuitemradio]').filter({ hasText: new RegExp(`^${name}`) }).first().click(); await closeTools(p); };
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-personas';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const MARK = 'ZEBRA-PERSONA-7731';
const PROMPT = `You are a pirate. Always say ${MARK}.`;
const b = await chromium.launch();
const errors = [];
const r = {};

async function open(viewport, touch) {
  const ctx = await b.newContext({ viewport, hasTouch: touch, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('dialog', (d) => d.accept());
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  return p;
}
const idle = (p) => p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
const plainStorage = (p) => p.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
const vaultRaw = (p) => p.evaluate(() => new Promise((res) => {
  const o = indexedDB.open('r0-vault');
  o.onsuccess = () => { const q = o.result.transaction('kv').objectStore('kv').getAll(); q.onsuccess = () => { o.result.close(); res(JSON.stringify(q.result, (k, v) => (v instanceof ArrayBuffer || ArrayBuffer.isView(v) ? Array.from(new Uint8Array(v.buffer ?? v)).map((x) => String.fromCharCode(x)).join('') : v))); }; };
}));

const p = await open({ width: 1280, height: 820 }, false);
await managePersonas(p);
await p.getByRole('dialog', { name: 'Personas' }).waitFor();
await p.screenshot({ path: `${out}/31-personas-sheet-desktop.png` });
await p.getByRole('button', { name: 'New persona' }).click();
await p.getByRole('button', { name: 'Save persona' }).click();
await p.getByText('Give the persona a name.').waitFor();
await p.getByLabel('Name').fill('Pirate');
await p.getByLabel('Instructions for the model').fill(PROMPT + ' My email is cap@example.com');
await p.getByText(/look like they contain an email address/).waitFor();
await p.screenshot({ path: `${out}/32-persona-editor-desktop.png` });
await p.getByLabel('Instructions for the model').fill(PROMPT);
// U-unfinished: closing the sheet by accident does not lose the text, and nothing of it is written anywhere
await p.keyboard.press('Escape');
await p.getByRole('dialog', { name: 'Personas' }).waitFor({ state: 'detached' });
assert.ok(!(await plainStorage(p)).includes(MARK), 'unfinished persona in plain local storage');
await managePersonas(p);
await p.getByText('This is the text you had not saved yet.').waitFor();
assert.equal(await p.getByLabel('Name').inputValue(), 'Pirate');
assert.equal(await p.getByLabel('Instructions for the model').inputValue(), PROMPT);
await p.getByRole('button', { name: 'Save persona' }).click();
await p.keyboard.press('Escape');
await p.getByRole('dialog', { name: 'Personas' }).waitFor({ state: 'detached' });
await managePersonas(p);
assert.equal(await p.getByText('This is the text you had not saved yet.').count(), 0, 'a saved persona came back as unsaved');
await p.getByRole('button', { name: 'Use Pirate in a new chat' }).click();
await p.getByRole('dialog').waitFor({ state: 'detached' });
await p.locator('.tool-chip').filter({ hasText: 'Persona: Pirate' }).waitFor(); // the new chat has the saved persona
await p.getByText(PROMPT).waitFor(); // preview under the picker
assert.ok(!(await plainStorage(p)).includes(MARK), 'persona in plain local storage');
assert.ok(!(await vaultRaw(p)).includes(MARK), 'persona stored unencrypted in IndexedDB');
r.stored = 'encrypted only';

await p.locator('textarea').fill('Hello captain');
await p.keyboard.press('Enter');
await idle(p);
assert.match(await p.locator('.msg.assistant').last().innerText(), new RegExp(`persona instructions \\(${PROMPT.length} characters\\)`));
await p.locator('.persona-chip').getByText('Persona:').waitFor();
await p.screenshot({ path: `${out}/33-persona-chat-desktop.png` });
r.sent = 'enclave got the persona';

// edit the persona: the existing chat keeps its copy
await settingsPage(p, 'Personas'); // APP-look: Settings > Personas holds its Manage personas
await managePersonas(p);
await p.getByRole('button', { name: 'Edit Pirate' }).click();
await p.getByLabel('Instructions for the model').fill('Be a parrot.');
await p.getByRole('button', { name: 'Save persona' }).click();
await p.keyboard.press('Escape');
await p.locator('.persona-chip summary').click();
await p.locator('.persona-chip').getByText(PROMPT).waitFor();
r.snapshot = 'old chat unchanged';

// reload: persona list and chat persona survive
await p.reload();
await p.locator('.history .hist').first().click();
await p.locator('.persona-chip').getByText('Pirate', { exact: true }).waitFor();
await p.getByRole('button', { name: 'New chat' }).click();
assert.equal((await personaLabels(p)).filter((t) => t === 'Pirate').length, 1);
await p.getByText('Be a parrot.').waitFor(); // new chat keeps the persona choice, with its current text
// built-in persona
await pickPersona(p, 'Concise');
await p.locator('textarea').fill('hi');
await p.keyboard.press('Enter');
await idle(p);
assert.match(await p.locator('.msg.assistant').last().innerText(), /persona instructions/);
// none
await p.getByRole('button', { name: 'New chat' }).click();
await pickPersona(p, 'None');
await p.locator('textarea').fill('plain');
await p.keyboard.press('Enter');
await idle(p);
assert.doesNotMatch(await p.locator('.msg.assistant').last().innerText(), /persona instructions/);
assert.equal(await p.locator('.persona-chip').count(), 0);
r.builtinAndNone = 'ok';
// delete
await settingsPage(p, 'Personas'); // APP-look: Settings > Personas holds its Manage personas
await managePersonas(p);
await p.getByRole('button', { name: 'Delete Pirate' }).click();
await p.getByText('None yet.').waitFor();
r.delete = 'ok';
await p.keyboard.press('Escape');

// mobile
const m = await open({ width: 360, height: 640 }, true);
await m.locator('.plus').waitFor();
assert.equal(await m.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false, 'mobile overflow');
await managePersonas(m);
await m.screenshot({ path: `${out}/34-personas-sheet-mobile.png` });
assert.equal(await m.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false, 'mobile sheet overflow');
r.mobile = 'ok';

console.log(JSON.stringify({ r, errors }, null, 1));
await b.close();
if (errors.length) process.exit(1);
