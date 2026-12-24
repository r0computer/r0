// SA-receiptfile: fuzzing of receipt files, the hostile input of `r0 verify <receipt>`, the SDK's verifyReceiptFile
// and the app's message panel. Invariants, for every mutated file that still looks like a receipt (isReceipt):
//  1. verifyReceipt returns checks and never throws, within the time limit;
//  2. "hash" and "r0sig" both pass only for the original signed core (same canonical form);
//  3. "content" passes only for the original conversation, "reasoning" only for the original reasoning.
// Plus the three faults this audit found (each a plain test): a malformed enclave signature threw, an unreadable
// answer time turned a removed post-quantum signature into a skip, and any key passed as "the r0 receipt key" when
// r0's config could not be loaded.
// Seeded: FUZZ_SEED=<n> FUZZ_ITERS=<n> npx vitest run packages/attest/test/receiptFileFuzz.test.ts
import { describe, it, expect } from 'vitest';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { ed25519 } from '@noble/curves/ed25519.js';
import { contentHash, reasoningHash, receiptHash, canonical, newSalt, type Receipt, type ReceiptCore } from '../src/receipt.ts';
import { verifyReceipt, verifyReceiptLocal, isReceipt } from '../src/receiptCheck.ts';
import { partsOf, partsHash } from '../src/parts.ts';
import { pqKeypair, pqSign, pqKeyId } from '../src/pqsig.ts';
import { bytesToHex, enc } from '../src/bytes.ts';

const ITERS = Number(process.env.FUZZ_ITERS ?? 300);
const SEED = Number(process.env.FUZZ_SEED ?? 20261224);

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (n: number) => Math.floor(next() * n);
  return { next, int, pick: <T>(xs: T[]) => xs[int(xs.length)] };
}
type R = ReturnType<typeof rng>;

const ODD: unknown[] = [null, 0, -1, 1.5, 2 ** 53, 1e308, '', 'x'.repeat(70), '0x' + 'f'.repeat(64), 'f'.repeat(64), 'not a date', [], [0], [''], {}, { a: 1 }, true, false];
/** Replace, delete or add a value somewhere in the JSON tree; flip one character of a string; grow an array. */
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
    else if (op === 1) Object.defineProperty(parent, r.pick(['__proto__', 'constructor', 'extra', 'toString', String(key) + ' ']), { value: structuredClone(r.pick(ODD)), enumerable: true, configurable: true, writable: true });
    else if (op === 2 && typeof parent[key] === 'string' && parent[key].length) { const s: string = parent[key], i = r.int(s.length); parent[key] = s.slice(0, i) + String.fromCharCode(s.charCodeAt(i) ^ 1) + s.slice(i + 1); }
    else if (op === 3 && Array.isArray(parent[key])) parent[key].push(structuredClone(r.pick(ODD)));
    else parent[key] = structuredClone(r.pick(ODD));
  }
  // Through JSON text, as a file would arrive.
  return JSON.parse(JSON.stringify(root));
}

// A full receipt, signed like production: both r0 receipt keys, an enclave signature, content, parts and reasoning.
const account = privateKeyToAccount(generatePrivateKey());
const pq = pqKeypair(new Uint8Array(32).fill(9));
const encKey = ed25519.utils.randomSecretKey();
const encPub = bytesToHex(ed25519.getPublicKey(encKey));
const CFG = { receiptSigner: account.address, receiptPqKeyId: pqKeyId(pq.publicKey) };
const MESSAGES = [{ role: 'user', content: 'What is 2 + 2?' }], ANSWER = 'It is 4.', REASONING = 'two plus two';

async function sign(core: ReceiptCore, extra: Partial<Receipt> = {}, withPq = true): Promise<Receipt> {
  const rh = receiptHash(core);
  return { format: 2, core, receiptHash: rh, r0: { signer: account.address, signature: await account.signMessage({ message: { raw: rh as `0x${string}` } }) },
    ...(withPq ? { r0pq: pqSign(rh, pq) } : {}), ...extra } as Receipt;
}
async function fullReceipt(): Promise<Receipt> {
  const salt = newSalt(), rq = 'a'.repeat(64), rs = 'b'.repeat(64), text = `m:${rq}:${rs}`;
  const core: ReceiptCore = { v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: 'm', measurement: 'x', quoteHash: '', e2eeKey: encPub,
    verifiedAt: '2026-12-24T03:00:00Z', answeredAt: '2026-12-24T03:00:05Z', chatId: 'c1', contentHash: contentHash(salt, MESSAGES, ANSWER),
    reasoningHash: reasoningHash(salt, REASONING), partsHash: partsHash(partsOf(salt, MESSAGES, ANSWER, [])), requestHash: rq, responseHash: rs, demo: false,
    checked: { state: 'verified', checks: 'tdx:pass,gpu:pass' },
    enclaveSig: { text, signature: bytesToHex(ed25519.sign(enc.encode(text), encKey)), signing_key: encPub, algo: 'ed25519' } };
  return sign(core, { salt: bytesToHex(salt), content: { messages: MESSAGES, answer: ANSWER, reasoning: REASONING, uses: [] } });
}

/** r0's API as the check sees it: config answers; the batch list and the chain are unreachable (anchor: a warning). */
const fetchImpl = (async (url: string) => {
  if (String(url).endsWith('/config')) return new Response(JSON.stringify(CFG), { status: 200 });
  return new Response('busy', { status: 503 });
}) as unknown as typeof fetch;
const read = async () => { throw new Error('offline'); };
const verify = (r: Receipt) => verifyReceipt(r, { api: 'http://r0.test/api', fetchImpl, read });

const LIMIT_MS = 3000;
const status = (checks: { id: string; status: string }[], id: string) => checks.find((c) => c.id === id)?.status;

describe('receipt file faults found by SA-receiptfile', () => {
  it('a malformed enclave signature is a failed check, not a crash', async () => {
    const good = await fullReceipt();
    for (const enclaveSig of [{ ...good.core.enclaveSig, text: 5 }, 'x', [], { text: null }]) {
      const r = await sign({ ...good.core, enclaveSig } as any);
      const res = await verify(r);
      expect(status(res.checks, 'enclave')).toBe('fail');
      expect(res.ok).toBe(false);
    }
  });
  it('an answer time that is not a date cannot turn a removed post-quantum signature into a skip', async () => {
    const good = await fullReceipt();
    for (const answeredAt of ['not a date', '', 5, '5', '2019', 'Dec 1 2026', null]) {
      const core = { ...good.core, answeredAt } as any;
      delete core.checked; delete core.reasoningHash;
      const checks = await verifyReceiptLocal(await sign(core, {}, false), CFG.receiptSigner, CFG.receiptPqKeyId);
      expect(status(checks, 'r0pq')).toBe('fail');
    }
  });
  it('without r0\'s current keys a valid signature is a warning, never "signed by the r0 receipt key"', async () => {
    const r = await fullReceipt();
    const checks = await verifyReceiptLocal(r);
    expect(status(checks, 'r0sig')).toBe('warn');
    expect(status(checks, 'r0pq')).toBe('warn');
    expect(checks.find((c) => c.id === 'r0sig')!.detail).toMatch(/could not be loaded/);
    const res = await verifyReceipt(r, { api: 'http://r0.test/api', fetchImpl: (async () => { throw new Error('offline'); }) as any, read });
    expect(status(res.checks, 'r0sig')).toBe('warn');
    // With them, the same file passes both.
    const ok = await verifyReceiptLocal(r, CFG.receiptSigner, CFG.receiptPqKeyId);
    expect([status(ok, 'r0sig'), status(ok, 'r0pq')]).toEqual(['pass', 'pass']);
  });
});

describe(`receipt file fuzz (seed ${SEED}, ${ITERS} iterations)`, () => {
  it('the untouched receipt passes every local check, so the fuzz starts from a passing input', async () => {
    const res = await verify(await fullReceipt());
    for (const id of ['hash', 'r0sig', 'r0pq', 'enclave', 'content', 'reasoning', 'checked']) expect([id, status(res.checks, id)]).toEqual([id, 'pass']);
    expect(res.ok).toBe(true);
  });
  it('no mutated file crashes the check or passes as something it is not', async () => {
    const r = rng(SEED), base = await fullReceipt(), coreText = canonical(base.core);
    const seen = { notReceipt: 0, failed: 0, passed: 0 };
    for (let i = 0; i < ITERS; i++) {
      const m = mutateTree(base, r);
      if (!isReceipt(m)) { seen.notReceipt++; continue; }
      const t = performance.now();
      let res;
      try { res = await verify(m); } catch (e: any) { throw new Error(`iteration ${i} threw: ${e?.stack ?? e}\n${JSON.stringify(m).slice(0, 2000)}`); }
      const dt = performance.now() - t;
      if (dt > LIMIT_MS) throw new Error(`iteration ${i} took ${Math.round(dt)} ms`);
      const c = res.checks;
      for (const x of c) expect(['pass', 'warn', 'skip', 'fail']).toContain(x.status);
      if (status(c, 'hash') === 'pass' && status(c, 'r0sig') === 'pass') expect(canonical(m.core)).toBe(coreText);
      if (status(c, 'content') === 'pass') { expect(m.content!.messages).toEqual(MESSAGES); expect(m.content!.answer).toBe(ANSWER); }
      if (status(c, 'reasoning') === 'pass') expect(m.content!.reasoning).toBe(REASONING);
      if (res.ok) seen.passed++; else seen.failed++;
    }
    // Coverage: most mutations must reach the check and most of those must fail.
    expect(seen.failed).toBeGreaterThan(ITERS / 3);
  }, Math.max(60_000, ITERS * 200));
});
