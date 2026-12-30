// Checks that every request the app sends through the relay uses the hybrid post-quantum gateway key
// (KEM 0x647A X-Wing, the key id the configuration currently offers; ids change as keys rotate weekly). Only loads the app (attestation goes through the relay); sends no chat message,
// so it is safe to run against production. Usage: node tests/browser/pq.mjs <appUrl>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const p = await (await b.newContext({ extraHTTPHeaders: url.includes('127.0.0.1') ? { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } : {} })).newPage();
const relay = [];
p.on('request', (q) => { if (q.method() === 'POST' && new URL(q.url()).pathname.endsWith('/relay')) { const d = q.postDataBuffer(); relay.push({ keyId: d[0], kem: (d[1] << 8) | d[2], bytes: d.length }); } });
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Verified|Partly|Demo/ }).waitFor({ timeout: 60000 });
await p.waitForLoadState('networkidle');
assert.ok(relay.length > 0, 'no relay requests seen');
const cfg = await (await fetch(new URL('api/config', url))).json();
const offered = cfg.gatewayKeys ? cfg.gatewayKeys.find((k) => k.kem === 'xwing').id : 2;
assert.ok(relay.every((r) => r.keyId === offered && r.kem === 0x647a), JSON.stringify({ offered, relay }));
console.log(JSON.stringify({ relayRequests: relay.length, allXWing: true, sample: relay[0] }));
await b.close();
