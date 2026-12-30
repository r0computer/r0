// E2E (demo stack, mock wallet): a wallet-locked vault signs the v2 message and unlocks after reload; a vault made
// before 2026-12-19 (v1 message, no msgV in its metadata) still unlocks with the v1 message.
// Usage: node tests/browser/wallet-vault.mjs <appUrl>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const ADDR = '0x00000000000000000000000000000000000000aa';
// deterministic mock wallet: signature = hex(SHA-256(message)) twice + '1b' (65 bytes); records what it was asked to sign
const wallet = `(() => {
  window.__signed = [];
  const hex = (u) => Array.from(u, (x) => x.toString(16).padStart(2, '0')).join('');
  window.ethereum = { request: async ({ method, params }) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['${ADDR}'];
    if (method === 'wallet_requestPermissions') { window.__perm = (window.__perm ?? 0) + 1; return [{ parentCapability: 'eth_accounts' }]; }
    // FIX-wallet4100: localStorage 'w4100' = how many signatures the wallet refuses with 4100 (as MetaMask on iOS did);
    // 'w4001' = the user declines
    if (method === 'personal_sign' && localStorage.getItem('w4001')) throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
    if (method === 'personal_sign' && Number(localStorage.getItem('w4100') ?? 0) > 0) {
      localStorage.setItem('w4100', String(Number(localStorage.getItem('w4100')) - 1));
      throw Object.assign(new Error('The requested method and/or account has not been authorized by the user.'), { code: 4100 });
    }
    if (method === 'personal_sign') {
      const bytes = new Uint8Array(params[0].slice(2).match(/../g).map((h) => parseInt(h, 16)));
      const msg = new TextDecoder().decode(bytes); window.__signed.push(msg);
      const d = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
      // NIGHT-2h: localStorage 'wform' = the same signature written as another wallet app writes it, or 'other' = a
      // different key's signature
      const f = localStorage.getItem('wform');
      if (f === 'v0') return '0x' + d + d + '00';
      if (f === 'upper') return '0x' + (d + d + '1b').toUpperCase();
      if (f === 'highs') return '0x' + d + (0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n - BigInt('0x' + d)).toString(16).padStart(64, '0') + '1c';
      if (f === 'other') return '0x' + d + d.split('').reverse().join('') + '1b';
      return '0x' + d + d + '1b';
    }
    throw new Error('unsupported ' + method);
  } };
})();`;
const errors = [];
async function page(noShred = false, viewport) {
  const ctx = await b.newContext({ ...(viewport ? { viewport } : {}), extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  await ctx.addInitScript(wallet);
  // SA-wipedisk: a browser that cannot write the vault's shred file (older Safari versions, Firefox private windows)
  if (noShred) await ctx.addInitScript(() => { delete FileSystemFileHandle.prototype.createWritable; });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  return { ctx, p };
}
const r = {};
/** Whether this page can keep the vault's shred file (not in WebKit's private/ephemeral sessions, for example). */
const opfsWorks = (p) => p.evaluate(async () => { try { const d = await navigator.storage.getDirectory(); const f = await d.getFileHandle('r0-probe', { create: true }); const w = await f.createWritable(); await w.close(); await d.removeEntry('r0-probe'); return true; } catch { return false; } });

// new vault: v2 message
{
  const { ctx, p } = await page();
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByRole('button', { name: 'Other ways' }).click(); // U3: the wallet lock is one tap further in
  await p.getByRole('button', { name: 'Use a wallet signature' }).click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const signed = await p.evaluate(() => window.__signed);
  assert.ok(signed.length >= 2 && signed.every((m) => m.startsWith('r0 encrypted history') && m.endsWith('key: r0-vault-v2')), JSON.stringify(signed));
  assert.ok(!signed.some((m) => /private chat/i.test(m)));
  await p.reload();
  await p.getByRole('button', { name: 'Unlock' }).click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const shred = () => p.evaluate(() => new Promise((res) => { const o = indexedDB.open('r0-vault'); o.onsuccess = () => { const q = o.result.transaction('meta').objectStore('meta').get('vault'); q.onsuccess = () => { o.result.close(); res(q.result?.shred); }; }; }));
  assert.equal(await shred(), (await opfsWorks(p)) ? 1 : undefined, 'shred on a new wallet vault (SA-wipedisk)');
  r.v2 = 'new vault signs v2 text, unlocks after reload';
  await ctx.close();
}

// old vault: build v1 metadata exactly as the earlier app did, then unlock with the current app. Twice: in a browser
// without the shred file (the original checks), and with it (SA-wipedisk: the vault moves to a shredded key at unlock).
async function v1(noShred) {
  const { ctx, p } = await page(noShred);
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByRole('button', { name: /Start without a lock/ }).waitFor(); // the setup screen is up
  await p.evaluate(async (addr) => {
    const V1 = 'r0 private chat\n\nSign to unlock your encrypted chat history on this device.\nThis signature never leaves your browser and costs nothing.\n\nkey: r0-vault-v1';
    const enc = new TextEncoder();
    const b64url = (u) => btoa(String.fromCharCode(...u)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const hex = (u) => Array.from(u, (x) => x.toString(16).padStart(2, '0')).join('');
    const d = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(V1))));
    const sig = '0x' + d + d + '1b';
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const ikm = await crypto.subtle.importKey('raw', enc.encode(sig), 'HKDF', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('r0 vault aes-256-gcm') }, ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode('r0-ok')));
    const meta = { method: 'wallet', address: addr, salt: b64url(salt), check: b64url(iv) + '.' + b64url(ct), createdAt: '2026-12-01T00:00:00Z' };
    // review 97g: a record in the old format (no name binding) is read and re-sealed with its name on unlock
    const iv2 = crypto.getRandomValues(new Uint8Array(12));
    const folders = b64url(iv2) + '.' + b64url(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv2 }, key, enc.encode(JSON.stringify([{ id: 'f1', name: 'Legacy folder' }])))));
    // review 98a: a record under some other key (as left by an interrupted wipe) must not stop the unlock
    const other = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    const iv3 = crypto.getRandomValues(new Uint8Array(12));
    const junk = b64url(iv3) + '.' + b64url(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv3 }, other, enc.encode('"x"'))));
    await new Promise((res, rej) => {
      const o = indexedDB.open('r0-vault', 1);
      o.onupgradeneeded = () => { o.result.createObjectStore('kv'); o.result.createObjectStore('meta'); };
      o.onsuccess = () => { const t = o.result.transaction(['meta', 'kv'], 'readwrite'); t.objectStore('meta').put(meta, 'vault'); t.objectStore('kv').put(folders, 'folders'); t.objectStore('kv').put(junk, 'stray'); t.oncomplete = () => { o.result.close(); res(); }; t.onerror = () => rej(t.error); };
      o.onerror = () => rej(o.error);
    });
  }, ADDR);
  await p.reload();
  await p.getByRole('button', { name: 'Unlock' }).click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const signed = await p.evaluate(() => window.__signed);
  assert.equal(signed.at(-1).split('\n')[0], 'r0 private chat');
  r.v1 = 'vault made with the v1 message still unlocks';
  await p.getByText('Legacy folder').first().waitFor({ state: 'attached', timeout: 10000 }); // APP-look: in the closed phone menu (hidden, not off-screen)
  const raw = await p.evaluate(() => new Promise((res) => { const o = indexedDB.open('r0-vault'); o.onsuccess = () => { const t = o.result.transaction(['kv', 'meta']); const q = t.objectStore('kv').get('folders'), m = t.objectStore('meta').get('vault'); t.oncomplete = () => { o.result.close(); res({ rec: q.result, aad: m.result.aad }); }; }; }));
  assert.ok(raw.rec.startsWith('v2.'), 'old record was not re-sealed');
  r.migrated = 'old-format record re-sealed with its name';
  const shredNow = await p.evaluate(() => new Promise((res) => { const o = indexedDB.open('r0-vault'); o.onsuccess = () => { const q = o.result.transaction('meta').objectStore('meta').get('vault'); q.onsuccess = () => { o.result.close(); res(q.result?.shred); }; }; }));
  if (!noShred) {
    assert.equal(shredNow, (await opfsWorks(p)) ? 1 : undefined, 'the v1 wallet vault did not move to a shredded key');
    await p.reload();
    await p.getByRole('button', { name: 'Unlock' }).click();
    await p.getByText('Legacy folder').first().waitFor({ state: 'attached', timeout: 30000 });
    r.v1shred = 'v1 wallet vault moved to a shredded key at unlock and opens again after reload';
    await ctx.close();
    return;
  }
  assert.equal(shredNow, undefined, 'a vault got a shred where the file cannot be written');
  // review 98a: a tab still running an older app version writes an unbound record after the migration; it is read,
  // and re-sealed at the next unlock
  await p.evaluate(async () => {
    const enc = new TextEncoder();
    const b64url = (u) => btoa(String.fromCharCode(...u)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const V1 = 'r0 private chat\n\nSign to unlock your encrypted chat history on this device.\nThis signature never leaves your browser and costs nothing.\n\nkey: r0-vault-v1';
    const hex = (u) => Array.from(u, (x) => x.toString(16).padStart(2, '0')).join('');
    const d = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(V1))));
    const db = await new Promise((res) => { const o = indexedDB.open('r0-vault'); o.onsuccess = () => res(o.result); });
    const meta = await new Promise((res) => { const q = db.transaction('meta').objectStore('meta').get('vault'); q.onsuccess = () => res(q.result); });
    const ikm = await crypto.subtle.importKey('raw', enc.encode('0x' + d + d + '1b'), 'HKDF', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: unb64(meta.salt), info: enc.encode('r0 vault aes-256-gcm') }, ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const rec = b64url(iv) + '.' + b64url(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify([{ id: 'f2', name: 'Old tab folder' }])))));
    await new Promise((res) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(rec, 'folders'); t.oncomplete = () => { db.close(); res(); }; });
  });
  await p.reload();
  await p.getByRole('button', { name: 'Unlock' }).click();
  await p.getByText('Old tab folder').first().waitFor({ state: 'attached', timeout: 30000 });
  const raw2 = await p.evaluate(() => new Promise((res) => { const o = indexedDB.open('r0-vault'); o.onsuccess = () => { const q = o.result.transaction('kv').objectStore('kv').get('folders'); q.onsuccess = () => { o.result.close(); res(q.result); }; }; }));
  assert.ok(raw2.startsWith('v2.'), 'record from the old tab was not re-sealed');
  r.oldTab = 'unbound record from an older tab read and re-sealed';
  await ctx.close();
}
// FIX-wallet4100 at 390 px: refused once -> one permission prompt, then the vault is made; refused every time -> one
// plain sentence that names "Start without a lock", never the wallet's raw text; declined -> "You declined in the wallet."
async function w4100(times, decline = false) {
  const { ctx, p } = await page(false, { width: 390, height: 844 });
  await p.goto(url);
  await p.evaluate(([t, d]) => { localStorage.setItem('w4100', String(t)); if (d) localStorage.setItem('w4001', '1'); }, [times, decline]);
  await p.getByText('Skip intro').click();
  await p.getByRole('button', { name: 'Other ways' }).click();
  await p.getByRole('button', { name: 'Use a wallet signature' }).click();
  if (times === 1) {
    await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
    assert.equal(await p.evaluate(() => window.__perm), 1, 'one permission prompt');
    r.once = 'refused once: one permission prompt, then the vault is made';
  } else {
    const e = p.locator('.onboard .error');
    await e.waitFor({ timeout: 15000 });
    const t = await e.innerText();
    assert.ok(!/not been authorized by the user|User rejected/.test(t), t);
    if (decline) { assert.match(t, /^You declined in the wallet\./); assert.ok(!/Start without a lock/.test(t), t); assert.equal(await p.evaluate(() => window.__perm ?? 0), 0); }
    else { assert.match(t, /did not allow this site.*"Start without a lock" works right away/s); assert.equal(await p.evaluate(() => window.__perm), 1, 'never more than one permission prompt'); }
    const box = await e.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390, 'error fits 390 px: ' + JSON.stringify(box));
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= 390), 'no sideways scroll at 390 px');
    // the device key still works at once from the same screen
    if (!decline) {
      await p.getByRole('button', { name: /Start without a lock/ }).click();
      await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
    }
    r[decline ? 'declined' : 'twice'] = decline ? 'declined: plain sentence, no permission prompt' : 'refused twice: plain sentence with Start without a lock, which then works';
  }
  await ctx.close();
}
// NIGHT-2h: a vault made with one wallet app unlocks when the same seed's signature comes back written another way
// (v as 00, upper-case hex, the other valid s), on a phone; a different key's signature is still refused.
{
  const { ctx, p } = await page(false, { width: 390, height: 844 });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByRole('button', { name: 'Other ways' }).click();
  await p.getByRole('button', { name: 'Use a wallet signature' }).click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  for (const f of ['v0', 'upper', 'highs', 'other', '']) {
    await p.evaluate((f) => localStorage.setItem('wform', f), f);
    await p.reload();
    await p.getByRole('button', { name: 'Unlock' }).click();
    if (f === 'other') {
      await p.getByText('This key does not unlock this vault.').waitFor({ timeout: 15000 });
      continue;
    }
    await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  }
  r.forms = 'same signature as v 00, upper case or other s unlocks; another key is refused; the usual form still unlocks';
  await ctx.close();
}
await w4100(1);
await w4100(5);
await w4100(0, true);
await v1(true);
await v1(false);
await b.close();
assert.deepEqual(errors, []);
console.log(JSON.stringify(r, null, 1));
