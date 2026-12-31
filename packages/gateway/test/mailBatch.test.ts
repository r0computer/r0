import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generatePrivateKey } from 'viem/accounts';
import { ReceiptBook } from '../src/receipts.ts';
import { verifyProof } from '../../attest/src/receipt.ts';

const leaf = (i: number) => '0x' + i.toString(16).padStart(2, '0').repeat(32);
const chain = (sent: { root: string; count: number }[]) => () => ({ writable: true, info: { network: 'base', chainId: 8453, anchor: '0xaa' }, anchoredTx: async () => undefined,
  anchorRoot: async (root: string, count: number) => { sent.push({ root, count }); return '0x' + '11'.repeat(32); }, anchoredWhere: async () => ({ block: 7, batch: 0 }) }) as any;
const TOKEN = 'm'.repeat(40);
const post = (book: ReceiptBook, body: unknown, token?: string) => book.routes()['POST /receipts/mail']({ method: 'POST', path: '/receipts/mail', query: new URLSearchParams(), headers: token ? { 'x-r0-mail-token': token } : {}, body: new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body)) } as any);
const out = async (r: any) => ({ status: r.status, j: r.body instanceof Uint8Array ? JSON.parse(new TextDecoder().decode(r.body)) : r.body });

describe('MAIL-batch: r0 mail leaves in the hourly batch', () => {
  it('the route is not there without a token, and a wrong token gets the same answer', async () => {
    const book = new ReceiptBook(fs.mkdtempSync(path.join(os.tmpdir(), 'r0mb-')), generatePrivateKey(), chain([]));
    expect((await out(await post(book, { leaves: [leaf(1)] }, TOKEN))).status).toBe(404);
    book.mailToken = 'short';
    expect((await out(await post(book, { leaves: [leaf(1)] }, 'short'))).status).toBe(404);
    book.mailToken = TOKEN;
    expect((await out(await post(book, { leaves: [leaf(1)] }))).status).toBe(404);
    expect((await out(await post(book, { leaves: [leaf(1)] }, 'n'.repeat(40)))).status).toBe(404);
    expect((await out(await post(book, { leaves: [leaf(1)] }, TOKEN + 'x'))).status).toBe(404);
    expect(book.proof(leaf(1)).status).not.toBe('pending');
  });
  it('bad input adds nothing', async () => {
    const book = new ReceiptBook(fs.mkdtempSync(path.join(os.tmpdir(), 'r0mb-')), generatePrivateKey(), chain([]));
    book.mailToken = TOKEN;
    expect((await out(await post(book, 'not json', TOKEN))).status).toBe(400);
    expect((await out(await post(book, { leaves: 'x' }, TOKEN))).status).toBe(400);
    expect((await out(await post(book, { leaves: [leaf(2), '0x12'] }, TOKEN))).status).toBe(400);
    expect(book.proof(leaf(2)).status).not.toBe('pending'); // all or nothing
    expect((await out(await post(book, { leaves: Array.from({ length: 2001 }, (_, i) => leaf(i % 250)) }, TOKEN))).status).toBe(400);
  });
  it('mail leaves are batched, kept across a restart, counted apart and not counted as receipts on the chain', async () => {
    const sent: { root: string; count: number }[] = [];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0mb-'));
    const book = new ReceiptBook(dir, generatePrivateKey(), chain(sent));
    book.mailToken = TOKEN;
    expect(await out(await post(book, { leaves: [leaf(3), leaf(4).toUpperCase().replace('0X', '0x')] }, TOKEN))).toEqual({ status: 200, j: { added: 2 } });
    expect(await out(await post(book, { leaves: [leaf(3), leaf(5)] }, TOKEN))).toEqual({ status: 200, j: { added: 1 } });
    expect(book.addNotary(leaf(6))).toBe('added');
    expect(book.proof(leaf(4)).status).toBe('pending');
    const again = new ReceiptBook(dir, generatePrivateKey(), chain(sent));
    await again.anchor();
    expect(sent).toEqual([{ root: expect.any(String), count: 0 }]);
    const b = again.list(8453).batches[0];
    expect(b).toMatchObject({ mail: 3, notary: 1 });
    expect(b.leaves).toHaveLength(4);
    const p: any = again.proof(leaf(5));
    expect(p.status).toBe('anchored');
    expect(verifyProof(leaf(5), p.proof, p.root)).toBe(true);
  });
  it('a batch without mail leaves has no mail field (the public list stays as it is)', async () => {
    const book = new ReceiptBook(fs.mkdtempSync(path.join(os.tmpdir(), 'r0mb-')), generatePrivateKey(), chain([]));
    book.addNotary(leaf(7));
    await book.anchor();
    expect(book.list(8453).batches[0]).not.toHaveProperty('mail');
    expect(fs.readFileSync(path.join((book as any).dir, 'receipts.json'), 'utf8')).not.toContain('pendingMail');
  });
});
