// Shared by the disk tests (SA-wipedisk, SA-ttldisk): reads a Chromium profile's raw files the way someone holding the
// disk would. Finds every stored AES/HKDF key and every sealed vault record, and tries each key (directly, and with any
// 32 bytes left in the profile as the shred) on each record. Returns the names that opened and their plain texts.
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto as wc } from 'node:crypto';

/** Every file under `dir`, as bytes. */
export const files = (dir) => fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f))).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f));
/** What someone with the profile's files can open: tries every serialised AES or HKDF key on every sealed record. */
export async function recover(dir) {
  const bufs = files(dir);
  const keys = [], names = new Set(), sealed = [];
  for (const b of bufs) {
    // Blink's CryptoKey serialisation: 'K', subtag 1 (AES) or 6 (KDF), ... then a 32-byte length and the raw key.
    for (let i = 0; i < b.length - 40; i++) if (b[i] === 0x4b && (b[i + 1] === 0x01 || b[i + 1] === 0x06)) for (let j = i + 2; j < i + 8; j++) if (b[j] === 0x20 && j + 33 <= b.length) keys.push(Buffer.from(b.subarray(j + 1, j + 33)));
    const lat = b.toString('latin1');
    for (const m of lat.matchAll(/v2\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{24,})/g)) sealed.push([m[1], m[2]]);
    let cur = '';
    for (let i = 0; i + 1 < b.length; i++) { const c = String.fromCharCode(b[i + 1]); if (b[i] === 0 && /[a-z0-9:_-]/i.test(c)) { cur += c; i++; } else { if (cur.length >= 4) names.add(cur); cur = ''; } }
  }
  // SA-ttldisk: record keys (the OPFS key file is a plain file in the profile): every one found is tried on inner seals
  const inner = [];
  for (const b of bufs) {
    const lat = b.toString('latin1');
    for (const m of lat.matchAll(/\{"v":1,"k":/g)) {
      let depth = 0, end = -1;
      for (let i = m.index; i < lat.length; i++) { if (lat[i] === '{') depth++; else if (lat[i] === '}' && --depth === 0) { end = i + 1; break; } }
      if (end < 0) continue;
      try { for (const list of Object.values(JSON.parse(lat.slice(m.index, end)).k)) for (const e of list) inner.push(e); } catch { /* cut */ }
    }
  }
  // the same record and key sit in several files (log, tables, copies): try each once
  const seenKeys = new Set(), seenSealed = new Set();
  const uniqKeys = keys.filter((k) => { const h = k.toString('hex'); return !seenKeys.has(h) && seenKeys.add(h); });
  const uniqSealed = sealed.filter(([iv, ct]) => { const h = iv + '.' + ct; return !seenSealed.has(h) && seenSealed.add(h); });
  const shredLike = [...new Set(bufs.filter((x) => x.length === 32).map((x) => x.toString('hex')))].map((h) => Buffer.from(h, 'hex'));
  // only strings shaped like vault record names ('chats', 'chat:<hex>', 'reply:0x<hex>', ...): the rest is noise
  const vaultNames = [...names].filter((n) => n.length <= 90 && /^[a-z][a-z-]*(:[0-9a-fx]{6,})?$/.test(n));
  const d64 = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  const cand = [];
  for (const k of uniqKeys) {
    try { cand.push(['aes', await wc.subtle.importKey('raw', k, 'AES-GCM', false, ['decrypt'])]); } catch { /* not AES */ }
    try { // a device base key: with every 32-byte run in an OPFS-like file left on disk as the salt
      const base = await wc.subtle.importKey('raw', k, 'HKDF', false, ['deriveKey']);
      for (const b of shredLike) cand.push(['shredded', await wc.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: b, info: new TextEncoder().encode('r0 vault device key v2') }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt'])]);
    } catch { /* not a KDF key */ }
  }
  async function openInner(t, n) {
    if (!t.startsWith('rk1.')) return t;
    const [id, iv, ct] = t.slice(4).split('.');
    for (const e of inner.filter((x) => x.id === id)) {
      try { const k = await wc.subtle.importKey('raw', d64(e.key), 'AES-GCM', false, ['decrypt']); return Buffer.from(await wc.subtle.decrypt({ name: 'AES-GCM', iv: d64(iv), additionalData: new TextEncoder().encode('r0-record/' + n) }, k, d64(ct))).toString('utf8'); } catch { /* not this one */ }
    }
    return t; // sealed with a key that is not on the disk: only the vault layer opened
  }
  const opened = new Set(), byKind = { aes: new Set(), shredded: new Set() }, texts = [];
  for (const [kind, k] of cand) for (const [iv, ct] of uniqSealed) for (const n of vaultNames) {
    try { const pt = await wc.subtle.decrypt({ name: 'AES-GCM', iv: d64(iv), additionalData: new TextEncoder().encode('r0-vault/' + n) }, k, d64(ct)); opened.add(n); byKind[kind].add(n); texts.push(await openInner(Buffer.from(pt).toString('utf8'), n)); break; } catch { /* no */ }
  }
  return { innerKeys: inner.length, keys: keys.length, sealed: sealed.length, opened: [...opened], oldForm: [...byKind.aes], newForm: [...byKind.shredded], texts };
}

