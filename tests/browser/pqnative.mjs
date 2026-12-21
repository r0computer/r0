// Item 119: cross-checks r0's post-quantum KEM code against the browser's own WebCrypto implementation (Chromium:
// 'MLKEM768-X25519' and 'ML-KEM-768', a separate codebase from the JS library r0 forked). For each KEM and each round:
//   1. the browser makes a key; r0 derives the key pair from the browser's exported seed and must get the same public key;
//   2. r0 encapsulates to the browser's public key; the browser decapsulates and must get r0's shared secret;
//   3. r0 makes a key from a fresh seed; the browser imports the public key, encapsulates, and r0 decapsulates to the same secret;
//   4. the browser imports r0's seed as a private key and decapsulates r0's own ciphertext to the same secret;
//   5. a ciphertext with one flipped bit gives a different secret on both sides (implicit rejection), and the same one.
// Needs a secure context, so the script serves a blank page on 127.0.0.1. Exits 0 with a note when the browser has
// no ML-KEM in WebCrypto (other engines today).
// Usage: node tests/browser/pqnative.mjs [rounds] [--record FILE] [--require]
//   --require fails (exit 1) when the browser lacks either KEM, instead of skipping it.
//   --record writes browser-made vectors (seed, public key, ciphertext, secret) that packages/attest/test/
//   webcryptoKem.test.ts checks in every build without a browser.
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';

// The forked library is linked into node_modules; its own imports resolve only from the link's location.
if (!process.env.NODE_PRESERVE_SYMLINKS) {
  const r = spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, NODE_PRESERVE_SYMLINKS: '1' } });
  process.exit(r.status ?? 1);
}
const { xwing } = await import('../../packages/attest/src/hpke.ts');
const { ml_kem768 } = await import('@r0computer/post-quantum/ml-kem.js');

const args = process.argv.slice(2);
const recIdx = args.indexOf('--record');
const recordFile = recIdx >= 0 ? args[recIdx + 1] : null;
// Review 120: the rounds argument is the first number that is not the --record file name.
const rounds = Number(args.find((a, i) => /^\d+$/.test(a) && (recIdx < 0 || i !== recIdx + 1)) ?? 24);
const requireAll = args.includes('--require');
const record = {};
const hex = (u) => Buffer.from(u).toString('hex');
const kems = {
  // r0's X-Wing (HPKE KEM 0x647A) as used on the device -> gateway layer, the Tinfoil layer and r0's own enclave.
  'MLKEM768-X25519': { pkLen: 1216, ctLen: 1120, seedLen: 32, keypair: (s) => xwing.keypair(s), encap: (pk) => xwing.encap(pk), decap: (c, sk) => xwing.decap(c, sk) },
  // Its ML-KEM-768 half alone, so a failure points at the right part.
  'ML-KEM-768': { pkLen: 1184, ctLen: 1088, seedLen: 64, keypair: (s) => { const k = ml_kem768.keygen(s); return { pk: k.publicKey, sk: k.secretKey }; },
    encap: (pk) => { const r = ml_kem768.encapsulate(pk); return { enc: r.cipherText, shared: r.sharedSecret }; }, decap: (c, sk) => ml_kem768.decapsulate(c, sk) },
};

const srv = http.createServer((_, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><title>pq</title>'); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const b = await chromium.launch();
const p = await b.newPage();
await p.goto(`http://127.0.0.1:${srv.address().port}/`);
const close = async () => { await b.close(); srv.close(); };

// Browser helpers, all byte arrays passed as hex.
await p.evaluate(() => {
  const h2b = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
  const b2h = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
  window.pq = {
    async has(name) { try { await crypto.subtle.generateKey({ name }, true, ['encapsulateBits', 'decapsulateBits']); return true; } catch { return false; } },
    async gen(name) { const k = await crypto.subtle.generateKey({ name }, true, ['encapsulateBits', 'decapsulateBits']); window.pq.key = k;
      return { pk: b2h(await crypto.subtle.exportKey('raw-public', k.publicKey)), seed: b2h(await crypto.subtle.exportKey('raw-seed', k.privateKey)) }; },
    async decapOwn(name, ct) { return b2h(await crypto.subtle.decapsulateBits({ name }, window.pq.key.privateKey, h2b(ct))); },
    async encapTo(name, pk) { const k = await crypto.subtle.importKey('raw-public', h2b(pk), { name }, true, ['encapsulateBits']);
      const r = await crypto.subtle.encapsulateBits({ name }, k); return { ct: b2h(r.ciphertext), ss: b2h(r.sharedKey) }; },
    async decapWithSeed(name, seed, ct) { const k = await crypto.subtle.importKey('raw-seed', h2b(seed), { name }, false, ['decapsulateBits']);
      return b2h(await crypto.subtle.decapsulateBits({ name }, k, h2b(ct))); },
  };
});

const result = { ua: await p.evaluate(() => navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0] ?? navigator.userAgent), rounds, kems: {} };
for (const [name, k] of Object.entries(kems)) {
  if (!(await p.evaluate((n) => window.pq.has(n), name))) {
    if (requireAll) { await close(); throw new Error(`${name} is not in this browser's WebCrypto (--require)`); }
    result.kems[name] = 'not in this browser: skipped'; continue;
  }
  let n = 0;
  for (let i = 0; i < rounds; i++) {
    // 1 + 2: browser key, r0 derives it from the seed, r0 encapsulates, browser decapsulates.
    const g = await p.evaluate((nm) => window.pq.gen(nm), name);
    assert.equal(g.pk.length / 2, k.pkLen); assert.equal(g.seed.length / 2, k.seedLen);
    const mine = k.keypair(Buffer.from(g.seed, 'hex'));
    assert.equal(hex(mine.pk), g.pk, `${name}: r0 derives another public key from the browser's seed`);
    if (recordFile && i < 6) {
      // A vector made entirely by the browser: its seed, its public key, its ciphertext and its secret.
      const be0 = await p.evaluate(([nm, pk]) => window.pq.encapTo(nm, pk), [name, g.pk]);
      // Review 120: also what the browser answers for the same ciphertext with one bit changed, in the ML-KEM part
      // (implicit rejection) and, for the hybrid, in the X25519 part (another shared point): r0 must give exactly that.
      const flip = (hx, at) => { const u = Buffer.from(hx, 'hex'); u[at] ^= 1 << (i % 8); return u.toString('hex'); };
      const tampered = [];
      for (const at of name === 'MLKEM768-X25519' ? [(i * 131) % 1088, 1088 + (i * 7) % 32] : [(i * 131) % 1088]) {
        const ct = flip(be0.ct, at);
        tampered.push({ at, ct, ss: await p.evaluate(([nm, c]) => window.pq.decapOwn(nm, c), [name, ct]) });
      }
      (record[name] ??= []).push({ seed: g.seed, pk: g.pk, ct: be0.ct, ss: be0.ss, tampered });
    }
    const e = k.encap(Buffer.from(g.pk, 'hex'));
    assert.equal(e.enc.length, k.ctLen);
    assert.equal(await p.evaluate(([nm, c]) => window.pq.decapOwn(nm, c), [name, hex(e.enc)]), hex(e.shared), `${name}: browser decapsulates r0's ciphertext to another secret`);
    // 3: r0 key, browser encapsulates, r0 decapsulates.
    const seed = randomBytes(k.seedLen);
    const kp = k.keypair(seed);
    const be = await p.evaluate(([nm, pk]) => window.pq.encapTo(nm, pk), [name, hex(kp.pk)]);
    assert.equal(hex(k.decap(Buffer.from(be.ct, 'hex'), kp.sk)), be.ss, `${name}: r0 decapsulates the browser's ciphertext to another secret`);
    // 4: browser imports r0's seed and opens r0's own ciphertext.
    const e2 = k.encap(kp.pk);
    assert.equal(await p.evaluate(([nm, s, c]) => window.pq.decapWithSeed(nm, s, c), [name, hex(seed), hex(e2.enc)]), hex(e2.shared), `${name}: browser opens r0's ciphertext with r0's seed to another secret`);
    // 5: a flipped bit (in the ML-KEM part for both KEMs) is rejected implicitly, the same way on both sides.
    const bad = Uint8Array.from(e2.enc); bad[(i * 37) % 1088] ^= 1 << (i % 8);
    const r0bad = hex(k.decap(bad, kp.sk));
    const brbad = await p.evaluate(([nm, s, c]) => window.pq.decapWithSeed(nm, s, c), [name, hex(seed), hex(bad)]);
    assert.notEqual(r0bad, hex(e2.shared), `${name}: a changed ciphertext opened to the real secret`);
    assert.equal(brbad, r0bad, `${name}: implicit rejection differs between r0 and the browser`);
    n++;
  }
  result.kems[name] = `${n} rounds agree (keygen from seed, both directions, seed import, implicit rejection)`;
}
if (recordFile) {
  fs.writeFileSync(recordFile, JSON.stringify({ note: 'Made by the browser\'s own WebCrypto (tests/browser/pqnative.mjs --record). Each vector: the browser\'s exported seed and public key, and a ciphertext and shared secret from the browser\'s encapsulateBits to that key.', browser: result.ua, made: new Date().toISOString().slice(0, 10), kems: record }, null, 1) + '\n');
  result.recorded = recordFile;
}
console.log(JSON.stringify(result));
await close();
