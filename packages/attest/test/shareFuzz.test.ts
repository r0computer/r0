// Fuzzing of shared answers (links and files), the hostile input of `r0 verify-share`, the SDK's verifyShare and the
// app's share page. Invariants, for every mutated input:
//  1. decodeShare / parseShare throw nothing but ShareError (or return);
//  2. whatever they accept runs through checkParts, checkReply, the receipt check and shareVerdict without throwing,
//     within the time limit;
//  3. a "verified" (or "partly") verdict only ever opens the original question and answer, of the original model.
// Seeded: FUZZ_SEED=<n> FUZZ_ITERS=<n> npx vitest run packages/attest/test/shareFuzz.test.ts
import { describe, it, expect } from 'vitest';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { contentHash, receiptHash, newSalt, type Receipt, type ReceiptCore } from '../src/receipt.ts';
import { verifyReceiptLocal } from '../src/receiptCheck.ts';
import { partsOf, partsHash } from '../src/parts.ts';
import { makeShare, withReply, checkReply, encodeShare, decodeShare, parseShare, checkParts, shareVerdict, ShareError, LINK_PREFIX, type SharePayload } from '../src/share.ts';
import { pqKeypair, pqSign, pqKeyId } from '../src/pqsig.ts';
import { bytesToHex, enc, b64url, b64urlDecode } from '../src/bytes.ts';
import { encryptRequest, decryptRequest, E2eeSseDecoder, KIND_EVENT, KIND_END } from '../src/e2ee.ts';

const ITERS = Number(process.env.FUZZ_ITERS ?? 300);
const SEED = Number(process.env.FUZZ_SEED ?? 20261224);

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (n: number) => Math.floor(next() * n);
  return { next, int, pick: <T>(xs: T[]) => xs[int(xs.length)] };
}
type R = ReturnType<typeof rng>;

/** Byte mutations: flip, set, truncate, insert, duplicate, delete. */
function mutateBytes(b: Uint8Array, r: R): Uint8Array {
  let x = b.slice();
  for (let k = 0, n = 1 + r.int(4); k < n; k++) {
    const op = r.int(6), i = x.length ? r.int(x.length) : 0;
    if (op === 0 && x.length) x[i] ^= 1 << r.int(8);
    else if (op === 1 && x.length) x[i] = r.int(256);
    else if (op === 2) x = x.slice(0, i);
    else if (op === 3) { const add = Array.from({ length: 1 + r.int(16) }, () => r.int(256)); x = new Uint8Array([...x.slice(0, i), ...add, ...x.slice(i)]); }
    else if (op === 4 && x.length) { const j = Math.min(x.length, i + 1 + r.int(32)); x = new Uint8Array([...x.slice(0, j), ...x.slice(i, j), ...x.slice(j)]); }
    else if (op === 5 && x.length) { const j = Math.min(x.length, i + 1 + r.int(32)); x = new Uint8Array([...x.slice(0, i), ...x.slice(j)]); }
  }
  return x;
}

/** Structural mutations: replace, delete or add a value at a random place in the JSON tree (type confusion, odd keys). */
const ODD: unknown[] = [null, 0, -1, 1.5, 2 ** 53, 1e308, '', 'x'.repeat(70), '0x' + 'f'.repeat(64), 'f'.repeat(64), [], [0], {}, { a: 1 }, true, false];
function mutateTree(v: any, r: R): any {
  const root = structuredClone(v);
  const paths: (string | number)[][] = [];
  const walk = (x: any, p: (string | number)[]) => { paths.push(p); if (x && typeof x === 'object') for (const k of Object.keys(x)) walk(x[k], [...p, Array.isArray(x) ? Number(k) : k]); };
  walk(root, []);
  for (let k = 0, n = 1 + r.int(3); k < n; k++) {
    const p = r.pick(paths.filter((q) => q.length));
    let parent = root;
    for (const s of p.slice(0, -1)) { parent = parent?.[s]; if (!parent || typeof parent !== 'object') break; }
    if (!parent || typeof parent !== 'object') continue;
    const key = p.at(-1)!, op = r.int(5);
    if (op === 0) delete parent[key];
    // defineProperty: a plain assignment to '__proto__' changes the prototype and never reaches the JSON text.
    else if (op === 1) Object.defineProperty(parent, r.pick(['__proto__', 'constructor', 'extra', 'toString', String(key) + ' ']), { value: structuredClone(r.pick(ODD)), enumerable: true, configurable: true, writable: true });
    else if (op === 2 && typeof parent[key] === 'string' && parent[key].length) { const s: string = parent[key], i = r.int(s.length); parent[key] = s.slice(0, i) + String.fromCharCode(s.charCodeAt(i) ^ 1) + s.slice(i + 1); }
    else if (op === 3 && Array.isArray(parent[key])) parent[key].push(structuredClone(r.pick(ODD)));
    else parent[key] = structuredClone(r.pick(ODD));
  }
  return root;
}

// A real share, signed like production: r0's two receipt keys, an enclave signature and an encrypted enclave reply.
const account = privateKeyToAccount(generatePrivateKey());
const pq = pqKeypair(new Uint8Array(32).fill(7));
const encKey = ed25519.utils.randomSecretKey();
const encPub = bytesToHex(ed25519.getPublicKey(encKey));
const cfg = { receiptSigner: account.address, receiptPqKeyId: pqKeyId(pq.publicKey) };
const wire = [{ role: 'system', content: 'hidden persona' }, { role: 'user', content: 'What is 2 + 2?' }];
const ANSWER = 'It is **4**.', QUESTION = 'What is 2 + 2?';

function enclaveReply(pieces: string[]) {
  const sk = ed25519.utils.randomSecretKey(), pk = bytesToHex(ed25519.getPublicKey(sk)), PATH = '/v1/chat/completions';
  const c = encryptRequest(pk, PATH, { model: 'm', stream: true, messages: [{ role: 'user', content: QUESTION }] });
  const srv = decryptRequest(sk, c.headers, c.body as any, PATH);
  const ev = pieces.map((t) => ({ choices: [{ delta: { content: t } }] }));
  let w = '';
  ev.forEach((e, i) => { w += `data: ${JSON.stringify({ id: 'x', encrypted_event: srv.seal(e, KIND_EVENT, i, false) })}\n\n`; });
  w += `data: ${JSON.stringify({ encrypted_end: srv.seal({ chunk_count: ev.length }, KIND_END, ev.length, true) })}\n\ndata: [DONE]\n\n`;
  new E2eeSseDecoder(c).push(w);
  const bytes = enc.encode(w);
  return { bytes, key: c.answerKey()!, rs: bytesToHex(sha256(bytes)) };
}

async function signedShare(mode: 'answer' | 'qa'): Promise<SharePayload> {
  const x = enclaveReply(['It is ', '**4**', '.']);
  const salt = newSalt(), rq = 'a'.repeat(64), text = `m:${rq}:${x.rs}`;
  const core: ReceiptCore = { v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: 'm', measurement: 'x', quoteHash: '', e2eeKey: encPub, verifiedAt: '2026-12-24T03:00:00Z', answeredAt: '2026-12-24T03:00:05Z',
    chatId: 'c1', contentHash: contentHash(salt, wire, ANSWER), requestHash: rq, responseHash: x.rs, demo: false,
    checked: { state: 'verified', checks: 'tdx:pass,gpu:pass' },
    enclaveSig: { text, signature: bytesToHex(ed25519.sign(enc.encode(text), encKey)), signing_key: encPub, algo: 'ed25519' },
    partsHash: partsHash(partsOf(salt, wire, ANSWER)) };
  const rh = receiptHash(core);
  const r: Receipt = { format: 2, core, receiptHash: rh, r0: { signer: account.address, signature: await account.signMessage({ message: { raw: rh as any } }) }, r0pq: pqSign(rh, pq),
    salt: bytesToHex(salt), content: { messages: wire, answer: ANSWER, uses: [] } } as Receipt;
  return withReply(makeShare(r, mode), x.bytes, x.key);
}

/** Time limit per input: generous for slow CI machines, still catches any blow-up. */
const LIMIT_MS = 3000;
/** Whole-test limit: about 15 ms per input is typical; leave room for slow machines and long FUZZ_ITERS runs. */
const TEST_MS = Math.max(30_000, ITERS * 2 * 60);
async function timed<T>(f: () => Promise<T>): Promise<T> {
  const t = performance.now();
  const v = await f();
  const dt = performance.now() - t;
  if (dt > LIMIT_MS) throw new Error(`took ${Math.round(dt)} ms`);
  return v;
}

/** Parses with `read`; accepted shares go through the whole check. Returns what happened, for the coverage counters. */
async function judge(read: () => Promise<SharePayload> | SharePayload): Promise<'refused' | 'failed' | 'opened'> {
  return timed(async () => {
    let p: SharePayload;
    try { p = await read(); } catch (e) { if (!(e instanceof ShareError)) throw new Error('parser threw something other than ShareError: ' + String((e as any)?.stack ?? e)); return 'refused'; }
    const bind = checkParts(p);
    const reply = await checkReply(p);
    const checks = await verifyReceiptLocal(p.receipt as Receipt, cfg.receiptSigner, cfg.receiptPqKeyId, 'test');
    const v = shareVerdict(p, reply ? [...checks, reply] : checks, bind.check, cfg);
    if (v.verdict !== 'verified' && v.verdict !== 'partly') return 'failed';
    // Accepted: it must be exactly the original text, model and reply (only harmless re-encodings may differ).
    expect(bind.opened?.answer).toBe(ANSWER);
    if (p.mode === 'qa') expect(bind.opened?.question).toBe(QUESTION);
    expect(p.receipt.core.model).toBe('m');
    // A removed reply is allowed (replies are optional; the share then no longer claims the enclave wrote the words).
    // A reply that is present must have passed.
    if (p.reply) expect(reply?.status).toBe('pass');
    return 'opened';
  });
}

describe(`share fuzz (seed ${SEED}, ${ITERS} iterations per target)`, () => {
  it('the untouched share is verified (link and file), so the fuzz starts from a passing input', async () => {
    for (const mode of ['answer', 'qa'] as const) {
      const p = await signedShare(mode);
      expect(await judge(() => parseShare(JSON.stringify(p)))).toBe('opened');
      expect(await judge(async () => decodeShare('https://app.r0.computer/' + await encodeShare(p)))).toBe('opened');
    }
  }, TEST_MS);

  it('share files: byte mutations of the JSON text', async () => {
    const r = rng(SEED);
    const text = enc.encode(JSON.stringify(await signedShare('qa')));
    const seen = { refused: 0, failed: 0, opened: 0 };
    for (let i = 0; i < ITERS; i++) seen[await judge(() => parseShare(new TextDecoder().decode(mutateBytes(text, r))))]++;
    expect(seen.refused + seen.failed).toBeGreaterThan(0);
  }, TEST_MS);

  it('share files: structural mutations (wrong types, missing and extra fields, changed strings)', async () => {
    const r = rng(SEED + 1);
    const seen = { refused: 0, failed: 0, opened: 0 };
    for (const mode of ['answer', 'qa'] as const) {
      const p = await signedShare(mode);
      for (let i = 0; i < ITERS; i++) seen[await judge(() => parseShare(JSON.stringify(mutateTree(p, r))))]++;
    }
    // Both the shape check and the later checks must have been reached, or the mutations test nothing.
    expect(seen.refused).toBeGreaterThan(0);
    expect(seen.failed).toBeGreaterThan(0);
  }, TEST_MS);

  it('share links: mutations of the compressed bytes and of the link text', async () => {
    const r = rng(SEED + 2);
    const link = await encodeShare(await signedShare('answer'));
    const z = b64urlDecode(link.slice(LINK_PREFIX.length));
    const seen = { refused: 0, failed: 0, opened: 0 };
    for (let i = 0; i < ITERS; i++) {
      seen[await judge(() => decodeShare(LINK_PREFIX + b64url(mutateBytes(z, r))))]++;
      seen[await judge(() => decodeShare(new TextDecoder().decode(mutateBytes(enc.encode('https://app.r0.computer/' + link), r))))]++;
    }
    expect(seen.refused).toBeGreaterThan(0);
  }, TEST_MS);

  it('the enclave reply inside a share: mutations of its compressed bytes never open other words', async () => {
    const r = rng(SEED + 3);
    const p = await signedShare('answer');
    const z = b64urlDecode(p.reply!.z);
    for (let i = 0; i < ITERS; i++) {
      const q = { ...p, reply: { ...p.reply!, z: b64url(mutateBytes(z, r)) || 'A' } };
      await judge(() => parseShare(JSON.stringify(q))); // judge asserts that only the original answer can open
    }
  }, TEST_MS);
});
