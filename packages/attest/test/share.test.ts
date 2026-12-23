// U-share: per-message commitment in receipts, share links (hostile input) and the rule for showing their text.
import { describe, it, expect } from 'vitest';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { ed25519 } from '@noble/curves/ed25519.js';
import { contentHash, receiptHash, receiptCoreError, newSalt, type Receipt, type ReceiptCore } from '../src/receipt.ts';
import { verifyReceiptLocal } from '../src/receiptCheck.ts';
import { partsOf, partsHash, normUses, validParts } from '../src/parts.ts';
import { makeShare, withReply, checkReply, encodeShare, decodeShare, parseShare, checkParts, shareVerdict, cannotShare, ShareError, MAX_READ_CHARS, LINK_PREFIX, type SharePayload } from '../src/share.ts';
import { pqKeypair, pqSign, pqKeyId } from '../src/pqsig.ts';
import { bytesToHex, enc, b64url } from '../src/bytes.ts';
import { encryptRequest, decryptRequest, E2eeSseDecoder, KIND_EVENT, KIND_END } from '../src/e2ee.ts';
import { sha256 } from '@noble/hashes/sha2.js';

const account = privateKeyToAccount(generatePrivateKey());
const pq = pqKeypair(new Uint8Array(32).fill(9));
const encKey = ed25519.utils.randomSecretKey();
const encPub = bytesToHex(ed25519.getPublicKey(encKey));
const cfg = { receiptSigner: account.address, receiptPqKeyId: pqKeyId(pq.publicKey) };

const wire = [
  { role: 'system', content: 'You are a pirate. Secret persona text.' },
  { role: 'user', content: 'earlier question' },
  { role: 'assistant', content: 'earlier answer' },
  { role: 'user', content: 'What is 2 + 2?' },
];

async function signed(o: { answer?: string; uses?: string[]; demo?: boolean; state?: 'verified' | 'degraded' | 'demo'; noEnclave?: boolean; noParts?: boolean; rs?: string } = {}): Promise<Receipt> {
  const salt = newSalt(), answer = o.answer ?? 'It is **4**.', rq = 'a'.repeat(64), rs = o.rs ?? 'b'.repeat(64);
  const text = `m:${rq}:${rs}`;
  const core: ReceiptCore = { v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: 'm', measurement: 'x', quoteHash: '', e2eeKey: encPub, verifiedAt: '2026-12-23T10:00:00Z', answeredAt: '2026-12-23T10:00:05Z',
    chatId: 'c1', contentHash: contentHash(salt, wire, answer), requestHash: rq, responseHash: rs, demo: !!o.demo,
    checked: { state: o.state ?? 'verified', checks: 'tdx:pass,gpu:pass' } };
  if (!o.noEnclave) core.enclaveSig = { text, signature: bytesToHex(ed25519.sign(enc.encode(text), encKey)), signing_key: encPub, algo: 'ed25519' };
  if (!o.noParts) core.partsHash = partsHash(partsOf(salt, wire, answer, o.uses));
  expect(receiptCoreError(core)).toBeUndefined();
  const rh = receiptHash(core);
  return { format: 2, core, receiptHash: rh, r0: { signer: account.address, signature: await account.signMessage({ message: { raw: rh as any } }) }, r0pq: pqSign(rh, pq),
    salt: bytesToHex(salt), content: { messages: wire, answer, uses: normUses(o.uses) } };
}

const local = (p: SharePayload) => verifyReceiptLocal(p.receipt as Receipt, cfg.receiptSigner, cfg.receiptPqKeyId, 'test');
async function verdictOf(p: SharePayload, c: any = cfg) { const b = checkParts(p); return { ...shareVerdict(p, await local(p), b.check, c), opened: b.opened }; }

describe('parts commitment', () => {
  it('is signed into the receipt and checked with the full file', async () => {
    const r = await signed({ uses: ['search', 'persona', 'bogus'] });
    expect(r.content!.uses).toEqual(['persona', 'search']);
    expect((await verifyReceiptLocal(r, cfg.receiptSigner, cfg.receiptPqKeyId)).find((c) => c.id === 'content')?.status).toBe('pass');
    // Same conversation but other uses: the content hash still matches, the message list does not.
    const lied = { ...r, content: { ...r.content!, uses: ['persona'] } };
    const c = (await verifyReceiptLocal(lied, cfg.receiptSigner, cfg.receiptPqKeyId)).find((x) => x.id === 'content');
    expect(c?.status).toBe('fail');
    expect(c?.detail).toMatch(/sharing/);
  });
  it('r0 signs only a 64-hex parts hash', () => {
    const core = { v: 1, kind: 'r0-answer-receipt', provider: 'p', model: 'm', measurement: '', quoteHash: '', e2eeKey: 'ab', verifiedAt: '2026-12-20T01:00:00Z', answeredAt: '2026-12-20T01:00:01Z', chatId: '', contentHash: 'a'.repeat(64), requestHash: '', responseHash: '', demo: true };
    expect(receiptCoreError({ ...core, partsHash: 'c'.repeat(64) })).toBeUndefined();
    expect(receiptCoreError({ ...core, partsHash: 'the answer text' })).toBe('bad field partsHash');
  });
  it('shape check refuses odd roles, uses and sizes', () => {
    expect(validParts({ roles: ['user'], leaves: ['a'.repeat(64)], uses: [] })).toBe(true);
    expect(validParts({ roles: ['admin'], leaves: ['a'.repeat(64)], uses: [] })).toBe(false);
    expect(validParts({ roles: ['user'], leaves: ['a'.repeat(64)], uses: ['x'] })).toBe(false);
    expect(validParts({ roles: ['user'], leaves: ['a'.repeat(64)], uses: ['search', 'search'] })).toBe(false);
    expect(validParts({ roles: ['user', 'user'], leaves: ['a'.repeat(64)], uses: [] })).toBe(false);
    expect(validParts({ roles: ['user'], leaves: ['a'.repeat(64)], uses: [], extra: 1 })).toBe(false);
  });
});

describe('share links', () => {
  it('answer only: round trip through a link, verified, nothing else revealed', async () => {
    const r = await signed({ uses: ['persona', 'document'] });
    const link = await encodeShare(makeShare(r, 'answer'));
    expect(link.startsWith(LINK_PREFIX)).toBe(true);
    for (const secret of ['pirate', 'earlier', '2 + 2', r.salt!]) expect(JSON.stringify(await decodeShare('https://app.r0.computer/' + link))).not.toContain(secret);
    const p = await decodeShare('https://app.r0.computer/' + link);
    const v = await verdictOf(p);
    expect(v.verdict).toBe('verified');
    expect(v.opened).toMatchObject({ answer: 'It is **4**.', hidden: { system: 1, user: 2, assistant: 1 }, uses: ['persona', 'document'] });
    expect(v.opened?.question).toBeUndefined();
  });
  it('question and answer', async () => {
    const p = await decodeShare(await encodeShare(makeShare(await signed(), 'qa')));
    const v = await verdictOf(p);
    expect(v.verdict).toBe('verified');
    expect(v.opened).toMatchObject({ question: 'What is 2 + 2?', hidden: { system: 1, user: 1, assistant: 1 } });
  });
  it('tampered: changed answer, question, uses, roles, swapped mode -> failed, no text', async () => {
    const r = await signed({ uses: ['persona'] });
    const base = makeShare(r, 'qa');
    const cases: ((p: SharePayload) => void)[] = [
      (p) => { p.open[1].c = 'It is 5.'; },
      (p) => { p.open[0].c = 'What is 2 + 3?'; },
      (p) => { p.parts.uses = []; },
      (p) => { p.parts.roles[0] = 'user'; },
      (p) => { p.mode = 'answer'; p.open = [p.open[1]]; p.open[0].i = 1; },
      (p) => { p.receipt.core.model = 'other'; },
      (p) => { p.receipt.core.checked = { state: 'verified', checks: 'tdx:fail' }; },
    ];
    for (const f of cases) {
      const p = structuredClone(base); f(p);
      let v: any;
      try { v = await verdictOf(parseShare(JSON.stringify(p))); } catch (e) { expect(e).toBeInstanceOf(ShareError); continue; }
      expect(v.verdict).toBe('failed');
    }
  });
  it('a receipt signed by someone else, without an enclave signature, or without the PQ signature is not shown', async () => {
    const other = privateKeyToAccount(generatePrivateKey());
    const r = await signed();
    const forged = { ...r, r0: { signer: other.address, signature: await other.signMessage({ message: { raw: r.receiptHash as any } }) } };
    expect((await verdictOf(makeShare(forged, 'answer'))).verdict).toBe('failed');
    expect((await verdictOf(makeShare(await signed({ noEnclave: true }), 'answer'))).verdict).toBe('failed');
    const { r0pq: _, ...noPq } = r;
    expect((await verdictOf(makeShare(noPq as Receipt, 'answer'))).verdict).toBe('failed');
    // r0's keys could not be loaded: nothing is claimed either way
    expect((await verdictOf(makeShare(r, 'answer'), {})).verdict).toBe('unchecked');
  });
  it('demo receipts show only on a demo server; partly verified is labelled', async () => {
    const d = makeShare(await signed({ demo: true, state: 'demo' }), 'answer');
    expect((await verdictOf(d)).verdict).toBe('failed');
    expect((await verdictOf(d, { ...cfg, mode: 'demo' })).verdict).toBe('demo');
    expect((await verdictOf(makeShare(await signed({ state: 'degraded' }), 'answer'))).verdict).toBe('partly');
  });
  it('older receipts cannot be shared', async () => {
    expect(cannotShare(await signed({ noParts: true }))).toMatch(/before sharing/);
    expect(cannotShare(undefined)).toMatch(/no receipt/);
  });
  it('cut, garbage, oversized and zip-bomb links are refused with a ShareError', async () => {
    const link = await encodeShare(makeShare(await signed(), 'answer'));
    const kinds = async (s: string) => { try { await decodeShare(s); return 'ok'; } catch (e: any) { expect(e).toBeInstanceOf(ShareError); return e.kind; } };
    expect(await kinds(link.slice(0, Math.floor(link.length / 2)))).toBe('cut');
    expect(await kinds(link.slice(0, -3))).toMatch(/cut|bad/);
    expect(await kinds(LINK_PREFIX)).toBe('cut');
    expect(await kinds(LINK_PREFIX + '<script>')).toBe('bad');
    expect(await kinds('https://example.org/#/x')).toBe('bad');
    expect(await kinds(LINK_PREFIX + 'A'.repeat(MAX_READ_CHARS + 1))).toBe('too-large');
    // 20 MB of zeros compresses to a short link: decompression must stop early
    const zeros = new Uint8Array(20_000_000);
    const z = new Uint8Array(await new Response(new Blob([zeros]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
    expect(b64url(z).length).toBeLessThan(MAX_READ_CHARS);
    expect(await kinds(LINK_PREFIX + b64url(z))).toBe('too-large');
    // valid compression of something that is not a share
    const junk = new Uint8Array(await new Response(new Blob([enc.encode('{"k":"r0-share","v":1,"mode":"answer","receipt":{},"__proto__":{}}')]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
    expect(await kinds(LINK_PREFIX + b64url(junk))).toBe('bad');
  });
  it('a typical answer fits in a link', async () => {
    const link = await encodeShare(makeShare(await signed({ answer: 'word '.repeat(400) }), 'qa'));
    expect(link.length).toBeLessThan(32_000);
  });
});

// U-share-proof-b: a real NEAR v4 reply, sealed by a test enclave key, opened by the device first (as the app does).
function reply(pieces: string[], reasoning = 'private thoughts') {
  const sk = ed25519.utils.randomSecretKey(), pk = bytesToHex(ed25519.getPublicKey(sk)), PATH = '/v1/chat/completions';
  const c = encryptRequest(pk, PATH, { model: 'm', stream: true, messages: [{ role: 'user', content: 'What is 2 + 2?' }] });
  const srv = decryptRequest(sk, c.headers, c.body as any, PATH);
  const ev = [{ choices: [{ delta: { reasoning_content: reasoning } }] }, ...pieces.map((t) => ({ choices: [{ delta: { content: t } }] }))];
  let w = '';
  ev.forEach((e, i) => { w += `data: ${JSON.stringify({ id: 'x', encrypted_event: srv.seal(e, KIND_EVENT, i, false) })}\n\n`; });
  w += `data: ${JSON.stringify({ encrypted_end: srv.seal({ chunk_count: ev.length }, KIND_END, ev.length, true) })}\n\ndata: [DONE]\n\n`;
  new E2eeSseDecoder(c).push(w);
  const bytes = enc.encode(w);
  return { bytes, key: c.answerKey()!, rs: bytesToHex(sha256(bytes)) };
}

describe('share with the enclave reply (U-share-proof-b)', () => {
  it('opens with the key alone, matches the shown answer, survives a file and a link round trip', async () => {
    const x = reply(['It is ', '**4**', '.']);
    const r = await signed({ rs: x.rs });
    const p = await withReply(makeShare(r, 'answer'), x.bytes, x.key);
    expect(await checkReply(p)).toMatchObject({ id: 'reply', status: 'pass' });
    const viaFile = parseShare(JSON.stringify(p));
    expect((await checkReply(viaFile))?.status).toBe('pass');
    const viaLink = await decodeShare(await encodeShare(p));
    expect((await checkReply(viaLink))?.status).toBe('pass');
    for (const secret of ['pirate', 'earlier', r.salt!]) expect(JSON.stringify(p)).not.toContain(secret);
    expect(await checkReply(makeShare(r, 'answer'))).toBeUndefined();
    const v = await verdictOf(p);
    expect(v.verdict).toBe('verified');
  });
  it('fails when the reply is not the signed one, does not open, says something else, or is cut', async () => {
    const x = reply(['It is ', '**4**', '.']);
    const r = await signed({ rs: x.rs });
    await expect(withReply(makeShare(r, 'answer'), enc.encode('other'), x.key)).rejects.toThrow(/does not match/);
    const p = await withReply(makeShare(r, 'answer'), x.bytes, x.key);
    const other = reply(['It is ', '**5**', '.']);
    const swapped = { ...p, reply: (await withReply(makeShare(await signed({ rs: other.rs }), 'answer'), other.bytes, other.key)).reply };
    expect((await checkReply(swapped))?.detail).toMatch(/not the one the enclave signed/);
    const badKey = { ...p, reply: { ...p.reply!, key: { ...p.reply!.key, rk: 'f'.repeat(64) } } };
    expect((await checkReply(badKey))?.detail).toMatch(/does not open/);
    // The sender's app recorded other words than the enclave sent: the receipt commits to "It is 5." but the reply says 4.
    const lie = await signed({ rs: x.rs, answer: 'It is **5**.' });
    const pl = await withReply(makeShare(lie, 'answer'), x.bytes, x.key);
    expect(checkParts(pl).check.status).toBe('pass');
    const ck = await checkReply(pl);
    expect(ck?.detail).toMatch(/says something else/);
    expect(shareVerdict(pl, [...await local(pl), ck!], checkParts(pl).check, cfg).verdict).toBe('failed');
    const cut = reply(['It is ', '**4**', '.']);
    const cutBytes = cut.bytes.slice(0, cut.bytes.length - 20);
    const rc = await signed({ rs: bytesToHex(sha256(cutBytes)) });
    const pc = await withReply(makeShare(rc, 'answer'), cutBytes, cut.key);
    expect((await checkReply(pc))?.status).toBe('fail');
    const garbage = { ...p, reply: { ...p.reply!, z: 'AAAA' } };
    expect((await checkReply(garbage))?.status).toBe('fail');
  });
  it('the shape check refuses odd reply fields', () => {
    const x = reply(['a']);
    const good = { key: x.key, z: 'AA' };
    const mk = (reply: unknown) => JSON.stringify({ ...JSON.parse(JSON.stringify(shareFixture)), reply });
    expect(() => parseShare(mk(good))).not.toThrow();
    for (const bad of [{ ...good, extra: 1 }, { ...good, z: '' }, { ...good, z: 'a+b' }, { ...good, key: { ...x.key, path: '/v1/images' } }, { ...good, key: { ...x.key, stream: false } },
      { ...good, key: { ...x.key, rk: 'zz' } }, { ...good, key: { ...x.key, v: 5 } }, { ...good, key: { ...x.key, more: 1 } }, 'x'])
      expect(() => parseShare(mk(bad))).toThrow(ShareError);
  });
});
let shareFixture: SharePayload;
await (async () => { shareFixture = makeShare(await signed(), 'answer'); })();
