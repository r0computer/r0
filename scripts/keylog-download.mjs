#!/usr/bin/env node
// Item 109: is this SHA-256 a `download` entry of r0's public key log? Reads every page of /keylog/entries.
// Usage: node scripts/keylog-download.mjs <sha256> [api, default http://127.0.0.1:8787]
// Prints the entry's note; exit 0 found, 1 not found, 2 the log could not be read.
import path from 'node:path';

export async function findDownload(h, base, fetchImpl = fetch) {
  for (let start = 0, pages = 0; pages < 10_000; pages++) {
    const r = await fetchImpl(`${base}/keylog/entries?start=${start}`);
    if (!r.ok) throw new Error(`key log: HTTP ${r.status}`);
    const { entries } = await r.json();
    if (!Array.isArray(entries)) throw new Error('key log: no entries');
    const e = entries.find((x) => x?.kind === 'download' && x.value === h);
    if (e) return e;
    if (!entries.length) return undefined;
    start += entries.length;
  }
  throw new Error('key log: too many pages');
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const [hash, api = 'http://127.0.0.1:8787'] = process.argv.slice(2);
  if (!/^[0-9a-f]{64}$/.test(hash ?? '')) { console.error('usage: keylog-download.mjs <sha256> [api]'); process.exit(2); }
  try {
    const e = await findDownload(hash, api.replace(/\/$/, ''));
    if (e) { console.log(e.note ?? ''); process.exit(0); }
    process.exit(1);
  } catch (err) { console.error(String(err.message ?? err)); process.exit(2); }
}
