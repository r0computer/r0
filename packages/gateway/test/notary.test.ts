import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generatePrivateKey } from 'viem/accounts';
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader } from '@x402/core/http';
import { ReceiptBook } from '../src/receipts.ts';
import { Main2Guard } from '../src/main2.ts';
import { notarySaleRoutes, parseNotaryInput } from '../src/notarySale.ts';
import { notaryHash, notaryLeaf, notaryNoteValid, checkNotary, makeNotaryNote, signNotaryNote, NOTARY_TAG } from '../../attest/src/notary.ts';
import { leafOf, receiptHash, verifyProof } from '../../attest/src/receipt.ts';
import { checkAnchor, ANCHORED_AT } from '../../attest/src/anchorCheck.ts';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, enc } from '../../attest/src/bytes.ts';
import { fullAuth } from './helpers.ts';

const core = (chatId: string): any => ({ v: 1, kind: 'r0-answer-receipt', provider: 'p', model: 'm', measurement: 'aa', quoteHash: '', e2eeKey: '', verifiedAt: '2026-12-25T10:00:00Z', answeredAt: '2026-12-25T10:00:00Z', chatId, contentHash: 'c', requestHash: '', responseHash: '', demo: false });
const H = '0x' + 'ab'.repeat(32);

function chainFake() {
  const sent: { root: string; count: number }[] = [];
  const c: any = { writable: true, info: { network: 'base', chainId: 8453, anchor: '0x9a9ca74d4927d2b8636e1faaf253b30f5fe58a55' }, anchoredTx: async () => undefined,
    anchorRoot: async (root: string, count: number) => { sent.push({ root, count }); return '0x' + (sent.length.toString(16).padStart(2, '0')).repeat(32); }, anchoredWhere: async () => ({ block: 7, batch: sent.length - 1 }) };
  return { c, sent };
}

describe('X402-notary: the leaf', () => {
  it('is domain-separated: a notarized receipt hash never makes that receipt look anchored', async () => {
    const rc = core('fake'), rh = receiptHash(rc);
    expect(notaryHash(rh)).toBe('0x' + bytesToHex(keccak_256(new Uint8Array([...enc.encode(NOTARY_TAG), ...Buffer.from(rh.slice(2), 'hex')]))));
    expect(notaryLeaf(rh)).not.toBe(leafOf(rh));
    // someone pays to notarize the receipt hash of a receipt r0 never signed: it goes into a real batch...
    const { c } = chainFake();
    const book = new ReceiptBook(fs.mkdtempSync(path.join(os.tmpdir(), 'r0n-')), generatePrivateKey(), () => c);
    book.addNotary(notaryLeaf(rh));
    await book.anchor();
    // ...and the receipt check still finds no batch for it
    const list = book.list(8453);
    const out = await checkAnchor({ core: rc, receiptHash: rh } as any, { list: async (id) => (id === 8453 ? list : { v: 1, chainId: 84532, contract: '', upTo: 0, nextAt: 0, batches: [] }), rpc: async () => '0x1', now: () => Date.parse('2026-12-28T00:00:00Z') });
    expect(out.state).not.toBe('anchored');
  });
  it('takes 32-byte hashes only', () => {
    expect(() => notaryHash('0x1234')).toThrow(/32 bytes/);
    expect(parseNotaryInput(enc.encode(JSON.stringify({ hash: H.toUpperCase().replace('0X', '0x') })))).toEqual({ hash: H });
    expect(parseNotaryInput(enc.encode(JSON.stringify({ hash: H, name: 'my novel' })))).toMatch(/unknown field: name.*nothing else/);
    expect(parseNotaryInput(enc.encode(JSON.stringify({ hash: 'abc' })))).toMatch(/64 hex/);
    expect(parseNotaryInput(enc.encode(JSON.stringify({ hash: H, text: 'x'.repeat(2000) })))).toMatch(/nothing else/);
  });
});

describe('X402-notary: the batch', () => {
  it('notary entries share the hourly batch; the count on the chain and every receipt total leave them out', async () => {
    const { c, sent } = chainFake();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n-'));
    const book = new ReceiptBook(dir, generatePrivateKey(), () => c);
    await book.sign(core('a')); await book.sign(core('b'));
    expect(book.addNotary(notaryLeaf(H))).toBe('added');
    expect(book.addNotary(notaryLeaf(H))).toBe('known');
    // kept across a restart while pending
    const again = new ReceiptBook(dir, generatePrivateKey(), () => c);
    await again.anchor();
    expect(sent).toEqual([{ root: expect.any(String), count: 2 }]);
    const b = again.list(8453).batches[0];
    expect(b).toMatchObject({ notary: 1, own: 0 });
    expect(b.leaves).toHaveLength(3);
    const p = again.proof(notaryLeaf(H));
    expect(p.status).toBe('anchored');
    if (p.status === 'anchored') expect(verifyProof(notaryLeaf(H), p.proof, p.root)).toBe(true);
    // an hour with notary entries only: one transaction with count 0 (r0's list says what it holds)
    again.addNotary(notaryLeaf('0x' + 'cd'.repeat(32)));
    await again.anchor();
    expect(sent[1].count).toBe(0);
    expect(again.list(8453).batches[1]).toMatchObject({ notary: 1 });
    // checked without r0: list + contract
    const out = await checkNotary(H, { list: async (id) => again.list(id), rpc: async (m, params: any) => { expect(params[0].data.startsWith(ANCHORED_AT)).toBe(true); return '0x' + (1766660000).toString(16); } });
    expect(out).toMatchObject({ state: 'anchored', time: 1766660000, chainId: 8453 });
    expect((await checkNotary('0x' + 'ee'.repeat(32), { list: async (id) => again.list(id), rpc: async () => '0x1' })).state).toBe('pending');
    expect((await checkNotary(H, { list: async (id) => again.list(id), rpc: async () => '0x0' })).state).toBe('mismatch');
  });
});

const PAY_TO = '0x' + '11'.repeat(20);
let txN = 0;
const facilitator = (ok = true) => ({
  calls: [] as string[],
  async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} } as any; },
  async verify() { this.calls.push('verify'); return { isValid: true } as any; },
  async settle() { this.calls.push('settle'); return ok ? { success: true, transaction: `0xn${++txN}`, network: 'eip155:84532' } : { success: false, errorReason: 'insufficient_funds' } as any; },
});
const post = (body: unknown, headers: Record<string, string> = {}) => ({ method: 'POST', path: '/notary', query: new URLSearchParams(), headers, body: typeof body === 'string' ? enc.encode(body) : enc.encode(JSON.stringify(body)), via: 'direct' as const, ip: '198.51.100.7' });

async function setup(ok = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n-'));
  const { c } = chainFake();
  const book = new ReceiptBook(dir, generatePrivateKey(), () => c);
  const fac = facilitator(ok);
  const routes = notarySaleRoutes({ book, chain: () => c.info, secret: () => '44'.repeat(32), publicKey: 'k', payTo: PAY_TO, facilitator: fac as any, dir: path.join(dir, 'jobs'),
    cap: new Main2Guard(path.join(dir, 'l.jsonl'), path.join(dir, 'off'), Date.now, { walletUsdPerDay: 0.5, totalUsdPerDay: 5 }, 'Notary entries', 'notary entries') });
  const pr = decodePaymentRequiredHeader(((await routes['POST /notary'](post(''))) as any).headers['payment-required']);
  const pay = () => ({ 'payment-signature': encodePaymentSignatureHeader({ x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: fullAuth(pr.accepts[0]) }, resource: pr.resource } as any) });
  return { routes, book, fac, pr, pay };
}
const proofOf = async (routes: any, h: string) => (await routes['GET /notary/proof']({ method: 'GET', path: '/notary/proof', query: new URLSearchParams({ hash: h }), headers: {}, body: new Uint8Array(), via: 'direct' })).body;

describe('X402-notary: paid with one x402 call', () => {
  it('a signed note at once; the hash enters the batch only once paid; the proof follows the batch', async () => {
    const { routes, book, fac, pr, pay } = await setup();
    expect(pr.accepts[0]).toMatchObject({ amount: '10000', network: 'eip155:84532' });
    expect((await proofOf(routes, H)).status).toBe('not received');
    const h = pay();
    const r: any = await routes['POST /notary'](post({ hash: H }, h));
    expect(r.status).toBe(200);
    expect(fac.calls).toEqual(['verify', 'settle']);
    expect(r.body.note).toMatchObject({ hash: H, leaf: notaryLeaf(H), chainId: 8453 });
    expect(r.body.note.limits).toMatch(/not show who made the work/);
    expect(notaryNoteValid(r.body, r.body.signature.key)).toBe(true);
    expect(notaryNoteValid({ ...r.body, note: { ...r.body.note, receivedAt: '2020-01-01T00:00:00.000Z' } })).toBe(false);
    expect((await proofOf(routes, H)).status).toBe('pending');
    // the same payment again: same note, nothing settled twice, no second leaf
    const again: any = await routes['POST /notary'](post({ hash: H }, h));
    expect(again.body.note).toEqual(r.body.note);
    expect(fac.calls).toEqual(['verify', 'settle']);
    await book.anchor();
    const p = await proofOf(routes, H);
    expect(p).toMatchObject({ status: 'anchored', anchored: { network: 'base', chainId: 8453 } });
    expect(verifyProof(notaryLeaf(H), p.proof, p.root)).toBe(true);
    expect(book.list(8453).batches[0]).toMatchObject({ notary: 1 });
  });
  it('refused settlement: no note, and nothing enters the batch; content is never taken', async () => {
    const { routes, pay } = await setup(false);
    const r: any = await routes['POST /notary'](post({ hash: H }, pay()));
    expect(r.status).toBe(402);
    expect(r.body.note).toBeUndefined();
    expect((await proofOf(routes, H)).status).toBe('not received');
    const t: any = await routes['POST /notary'](post({ hash: H, file: 'aGVsbG8=' }, pay()));
    expect(t.status).toBe(400);
  });
  it('a note signed by another key or for another hash does not pass', () => {
    const n = makeNotaryNote(H, { receivedAt: new Date(), batchDue: new Date(), proofBase: 'x', chainId: 8453 });
    const s = signNotaryNote(n, '55'.repeat(32));
    expect(notaryNoteValid(s)).toBe(true);
    expect(notaryNoteValid(s, 'ab'.repeat(32))).toBe(false);
    expect(notaryNoteValid({ ...s, note: { ...n, hash: '0x' + 'cd'.repeat(32) } })).toBe(false);
  });
});
