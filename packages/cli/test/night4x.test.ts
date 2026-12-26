// NIGHT-4x: receipts.verify takes a receipt as developers have it: object, file text, or the app's proof download.
import { describe, it, expect } from 'vitest';
import { R0, R0Error } from '../src/client.ts';

const noNet = (async () => { throw new TypeError('fetch failed'); }) as typeof fetch;
const SHAPED = { core: { model: 'm' }, receiptHash: '0x1', r0: { signer: '0x1', signature: '0x1' } };
const outcome = (p: Promise<any>) => p.then((r) => (r.ok ? 'passed' : 'checked, failed'), (e) => (e instanceof R0Error ? e.message : 'other: ' + e));

describe('NIGHT-4x: receipts.verify inputs', () => {
  const r0 = new R0({ free: true, api: 'http://gw/api', fetchImpl: noNet });
  it('the text of a receipt file and a proof download reach the checks, like the object', async () => {
    const obj = await outcome(r0.receipts.verify(SHAPED as any));
    expect(await outcome(r0.receipts.verify(JSON.stringify(SHAPED, null, 1) + '\n'))).toBe(obj);
    expect(await outcome(r0.receipts.verify({ kind: 'r0-answer-proof', receipt: SHAPED, evidence: {} } as any))).toBe(obj);
    expect(obj).not.toMatch(/not an r0 receipt|not JSON/);
  });
  it('says what to give instead', async () => {
    expect(await outcome(r0.receipts.verify('hello'))).toBe('this text is not JSON: give completion.r0.receipt, or the text of a receipt file');
    expect(await outcome(r0.receipts.verify({ kind: 'r0-chat-proof', answers: [] } as any))).toMatch(/^this is a whole chat's audit file: check it with the command line \(r0 verify FILE\)/);
    expect(await outcome(r0.receipts.verify('{"answer":"hi"}'))).toMatch(/^this is not an r0 receipt: give completion\.r0\.receipt/);
  });
});
