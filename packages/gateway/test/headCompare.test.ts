import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifyMessage } from 'viem';
import { KeyLog } from '../src/keyLog.ts';
import { ReceiptBook } from '../src/receipts.ts';
import { setLogSink } from '../src/log.ts';
import { encodeHead, decodeHead, compareHeads } from '../../attest/src/headCompare.ts';
import { bytesToHex, randomBytes } from '../../attest/src/bytes.ts';

const verifySig = (message: string, signature: string, address: string) => verifyMessage({ address: address as any, message, signature: signature as any });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0-headcmp-'));

describe('comparing key log heads between people', () => {
  setLogSink(() => {});
  const book = new ReceiptBook(tmp(), ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32)));
  const signer = { address: book.signer, sign: (m: string) => book.signText(m) };
  let t = Date.parse('2026-12-19T10:00:00Z');
  const now = () => (t += 1000);
  const proofOf = (l: KeyLog) => async (first: number, second: number) => ((await l.routes()['GET /keylog/consistency']({ query: new URLSearchParams({ first: String(first), second: String(second) }) } as any)) as any).body.proof;

  it('tells same, older, newer and a split view apart, and refuses codes r0 did not sign', async () => {
    const a = new KeyLog(path.join(tmp(), 'a.json'), signer, now);
    a.add('ohttp-key', 'aa'); a.add('credit-issuer-key', 'bb'); a.add('receipt-signer', book.signer);
    const h3 = await a.head();
    a.add('app-build', 'cc'.repeat(32));
    const h4 = await a.head();
    const mine = { head: h4, entries: a.list() };
    const base = { signer: book.signer, verifySig, proof: proofOf(a) };
    expect(decodeHead(encodeHead(h4))).toEqual({ size: 4, root: h4.root, at: h4.at, signature: h4.signature });
    expect(await compareHeads({ ...base, mine, code: encodeHead(h4) })).toMatchObject({ status: 'same' });
    expect(await compareHeads({ ...base, mine, code: ' ' + encodeHead(h3) + '\n' })).toMatchObject({ status: 'older' });
    // this device is behind: r0 must prove the other head extends this one
    const behind = { head: h3, entries: a.list().slice(0, 3) };
    expect(await compareHeads({ ...base, mine: behind, code: encodeHead(h4) })).toMatchObject({ status: 'newer' });
    expect(await compareHeads({ ...base, mine: behind, code: encodeHead(h4), proof: async () => ['00'.repeat(32)] })).toMatchObject({ status: 'unproven' });
    expect(await compareHeads({ ...base, mine: behind, code: encodeHead(h4), proof: async () => { throw new Error('offline'); } })).toMatchObject({ status: 'unproven' });
    // r0 signs a different log for someone else: a split view
    const b = new KeyLog(path.join(tmp(), 'b.json'), signer, now);
    b.add('ohttp-key', 'aa'); b.add('credit-issuer-key', 'EVIL');
    const s = await compareHeads({ ...base, mine, code: encodeHead(await b.head()) });
    expect(s.status).toBe('split');
    expect(s.detail).toMatch(/r0 signed two different logs/);
    // codes that prove nothing
    expect((await compareHeads({ ...base, mine, code: 'hello' })).status).toBe('invalid');
    const forged = encodeHead({ ...(await b.head()), signature: h4.signature });
    expect((await compareHeads({ ...base, mine, code: forged })).status).toBe('invalid');
    const other = new ReceiptBook(tmp(), ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32)));
    const c = new KeyLog(path.join(tmp(), 'c.json'), { address: other.signer, sign: (m: string) => other.signText(m) }, now);
    c.add('ohttp-key', 'zz');
    expect((await compareHeads({ ...base, mine, code: encodeHead(await c.head()) })).status).toBe('invalid');
  });
});
