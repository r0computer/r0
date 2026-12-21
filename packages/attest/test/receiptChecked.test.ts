import { describe, it, expect } from 'vitest';
import { checkedFrom, validChecked, parseCheckedList, receiptHash, type ReceiptCore } from '../src/receipt.ts';
import { describeChecked } from '../src/receiptCheck.ts';

const root = 'ab'.repeat(32);

describe('checks recorded in a receipt', () => {
  it('builds a compact record from a verification and parses it back', () => {
    const c = checkedFrom('degraded', [{ id: 'report', status: 'pass' }, { id: 'GPU attest_x', status: 'warn' }, { id: 'keylog', status: 'pass' }], { size: 9, root }, 'vLLM sha256:1234…');
    expect(c).toEqual({ state: 'degraded', checks: 'report:pass,gpu-attest-x:warn,keylog:pass', keyLog: { size: 9, root }, engine: 'vLLM sha256:1234…' });
    expect(parseCheckedList(c!.checks)).toEqual([{ id: 'report', status: 'pass' }, { id: 'gpu-attest-x', status: 'warn' }, { id: 'keylog', status: 'pass' }]);
    expect(describeChecked(c!)).toBe('as reported by the sending app: degraded; 2 pass, 1 warn; key log of 9 entries, root abababababababab…; software vLLM sha256:1234…');
  });
  it('records nothing for a failed verification, and drops a bad key log head or odd characters', () => {
    expect(checkedFrom('failed', [{ id: 'report', status: 'fail' }])).toBeUndefined();
    expect(checkedFrom('verified', [])).toBeUndefined();
    const c = checkedFrom('verified', [{ id: 'a', status: 'pass' }], { size: 0, root }, 'x\ny')!;
    expect(c.keyLog).toBeUndefined();
    expect(c.engine).toBe('x?y');
    expect(checkedFrom('verified', Array.from({ length: 60 }, (_, i) => ({ id: 'c' + i, status: 'pass' })))!.checks.split(',').length).toBe(40);
  });
  it('rejects anything that could carry free text', () => {
    const ok = { state: 'verified', checks: 'a:pass' };
    expect(validChecked(ok)).toBe(true);
    for (const bad of [null, [], 'x', { ...ok, extra: 1 }, { ...ok, state: 'failed' }, { ...ok, checks: '' }, { ...ok, checks: 'a:ok' }, { ...ok, checks: 'a:pass,' },
      { ...ok, checks: 'a'.repeat(21) + ':pass' }, { ...ok, checks: Array(41).fill('a:pass').join(',') }, { ...ok, keyLog: { size: 1, root, note: 'x' } },
      { ...ok, keyLog: { size: 1.5, root } }, { ...ok, engine: '' }, { ...ok, engine: 'é' }, { ...ok, engine: 'x'.repeat(301) }])
      expect(validChecked(bad)).toBe(false);
  });
  it('is covered by the receipt hash, so r0 signatures cover it', () => {
    const core = { v: 1, kind: 'r0-answer-receipt', provider: 'p', model: 'm', measurement: 'm', quoteHash: '', e2eeKey: 'k', verifiedAt: 'a', answeredAt: 'b', chatId: '', contentHash: 'c'.repeat(64), requestHash: 'r', responseHash: 's', demo: false } as ReceiptCore;
    const a = receiptHash({ ...core, checked: { state: 'verified', checks: 'a:pass' } });
    expect(a).not.toBe(receiptHash(core));
    expect(a).not.toBe(receiptHash({ ...core, checked: { state: 'verified', checks: 'a:warn' } }));
  });
});

describe('checked key log against today\'s log', () => {
  const core = (): ReceiptCore => ({ v: 1, kind: 'r0-answer-receipt', provider: 'p', model: 'm', measurement: 'm', quoteHash: '', e2eeKey: 'ab', verifiedAt: '2026-12-19T10:00:00Z', answeredAt: '2026-12-19T10:00:00Z', chatId: '', contentHash: 'c'.repeat(64), requestHash: '', responseHash: '', demo: false, checked: { state: 'verified', checks: 'report:pass', keyLog: { size: 3, root } } });
  const signer = '0x' + '11'.repeat(20);
  const run = async (head: (() => Promise<any>)) => {
    const f = (async (url: string) => {
      if (url.endsWith('/config')) return { ok: true, status: 200, json: async () => ({ receiptSigner: signer }) };
      if (url.endsWith('/keylog/head')) return head();
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const r = { core: core(), receiptHash: '0x', r0: { signer, signature: '0x' } } as any;
    const { verifyReceipt } = await import('../src/receiptCheck.ts');
    return (await verifyReceipt(r, { api: 'https://x', fetchImpl: f })).checks.find((c) => c.id === 'checkedlog')!;
  };
  it('fails when r0 answers with a head that does not verify; warns only when r0 cannot be reached', async () => {
    expect((await run(async () => ({ ok: true, status: 200, json: async () => ({ signer, size: 3, root, signature: '0x' + '00'.repeat(65) }) }))).status).toBe('fail');
    expect((await run(async () => ({ ok: true, status: 200, json: async () => { throw new Error('not json'); } }))).status).toBe('fail');
    expect((await run(async () => ({ ok: true, status: 200, json: async () => ({ signer: '0x' + '22'.repeat(20), size: 3, root, signature: '0x' }) }))).status).toBe('fail');
    expect((await run(async () => { throw new Error('network down'); })).status).toBe('warn');
    expect((await run(async () => ({ ok: false, status: 503, json: async () => ({ error: 'busy' }) }))).status).toBe('warn');
  });
});

describe('receipt core: field names', () => {
  it('refuses inherited object property names (no free text through constructor, toString or __proto__)', async () => {
    const { receiptCoreError } = await import('../src/receipt.ts');
    const core = { v: 1, kind: 'r0-answer-receipt', provider: 'p', model: 'm', measurement: 'm', quoteHash: '', e2eeKey: 'ab', verifiedAt: '2026-12-19T10:00:00Z', answeredAt: '2026-12-19T10:00:00Z', chatId: '', contentHash: 'c'.repeat(64), requestHash: '', responseHash: '', demo: false };
    expect(receiptCoreError(core)).toBeUndefined();
    for (const k of ['constructor', 'toString', 'hasOwnProperty']) expect(receiptCoreError({ ...core, [k]: 'any text' })).toBe('unexpected field');
    expect(receiptCoreError(JSON.parse(JSON.stringify(core).replace('{', '{"__proto__":{"x":"text"},')))).toBe('unexpected field');
  });
});
