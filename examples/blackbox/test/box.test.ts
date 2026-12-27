// blackbox: reading ~/.r0/receipts.jsonl in plain words, and "on Base yes or not yet" from r0's list and the chain.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readEntries, readable, asked, answered, told, onBase, baseWords, onceFetch, net, proofLink } from '../src/box.ts';
import { contentHash, receiptHash, leafOf, type Receipt } from '../../../packages/attest/src/receipt.ts';
import { bytesToHex } from '../../../packages/attest/src/bytes.ts';
import { ANCHOR_CHAINS, BASE_MAINNET, BASE_SEPOLIA, ANCHORED_AT } from '../../../packages/attest/src/anchorCheck.ts';
import { receiptFromHash } from '../../../packages/attest/src/receiptLink.ts';

const hex = (n: number, c: string) => c.repeat(n);
function receipt(messages: { role: string; content: string }[], answer: string, answeredAt = new Date().toISOString()): Receipt {
  const salt = new Uint8Array(32).fill(7);
  const core: any = { v: 1, kind: 'r0-answer-receipt', provider: 'near', model: 'Qwen/Qwen3.6-35B-A3B-FP8', measurement: 'm', quoteHash: '', e2eeKey: '',
    verifiedAt: answeredAt, answeredAt, chatId: '', contentHash: contentHash(salt, messages, answer), requestHash: '', responseHash: hex(64, 'b'), demo: false };
  return { format: 2, core, receiptHash: receiptHash(core), r0: { signer: '0x' + hex(40, '1'), signature: '0x' + hex(130, '2') }, salt: bytesToHex(salt), content: { messages, answer } } as any;
}
const line = (r: Receipt) => JSON.stringify({ at: r.core.answeredAt, model: r.core.model, receipt: r });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'blackbox-'));

describe('blackbox: the receipts file in plain words', () => {
  it('numbers entries by line, keeps broken and foreign lines marked, and a missing file is empty', () => {
    const d = tmp(), f = path.join(d, 'receipts.jsonl');
    const a = receipt([{ role: 'user', content: 'What is a stop-loss order?' }], 'An order that sells when the price falls to a set level.');
    fs.writeFileSync(f, [line(a), '', '{"cut', JSON.stringify({ at: 'x', model: 'y', receipt: { core: { kind: 'other' } } }), line(a)].join('\n') + '\n');
    const e = readEntries(f);
    expect(e.map((x) => x.n)).toEqual([1, 3, 4, 5]);
    expect(e[1].broken).toMatch(/not readable/);
    expect(e[2].broken).toMatch(/not an r0 answer receipt/);
    expect(e[3].receipt?.receiptHash).toBe(a.receiptHash);
    expect(readEntries(path.join(d, 'none.jsonl'))).toEqual([]);
  });

  it('shows what was asked and answered, tool calls and results as words', () => {
    const tools = '[tools] [{"function":{"name":"get_price"}}]';
    const call = 'Let me look.\n[tool calls] [{"function":{"arguments":"{\\"symbol\\":\\"ETH\\"}","name":"get_price"},"id":"c1","type":"function"}]';
    const r = receipt([{ role: 'system', content: tools }, { role: 'user', content: 'ETH price?' }, { role: 'assistant', content: call }, { role: 'user', content: '[tool result c1] 3120.55' }], 'ETH is at 3,120.55 USD.');
    expect(asked(r)).toBe('(tool result) 3120.55');
    expect(answered(r)).toBe('ETH is at 3,120.55 USD.');
    expect(readable(call)).toBe('Let me look.\ncalls get_price({"symbol":"ETH"})');
    expect(told(r).map((m) => m.content)).toEqual(['(tools offered) [{"function":{"name":"get_price"}}]', 'ETH price?', 'Let me look.\ncalls get_price({"symbol":"ETH"})', '(tool result) 3120.55']);
    const thought = { ...r, content: { messages: [{ role: 'user', content: 'q' }], answer: '\n\n', reasoning: 'Let me think' } } as Receipt;
    expect(answered(thought)).toMatch(/^\(no answer text: the model spent its token limit on reasoning/);
    expect(answered({ ...r, content: { messages: [], answer: ' ' } } as Receipt)).toBe('(empty answer)');
    const bare = { ...r, salt: undefined, content: undefined } as Receipt;
    expect(asked(bare)).toMatch(/hashes only/);
    expect(answered(bare)).toMatch(/hashes only/);
  });

  it('the proof link carries no text and no salt', () => {
    const r = receipt([{ role: 'user', content: 'my secret question' }], 'my secret answer');
    const link = proofLink(r);
    expect(link.startsWith('https://proof.r0.computer/check/#r=')).toBe(true);
    const inside = receiptFromHash(link.slice(link.indexOf('#')))!;
    expect(inside).not.toMatch(/secret|"salt"|"content"/);
    expect(JSON.parse(inside).receiptHash).toBe(r.receiptHash);
  });
});

describe('blackbox: on Base yes or not yet', () => {
  /** r0's API and Base, faked: `batches` on mainnet hold these leaves, the contract holds `roots` */
  function fakeNet(leaves: string[], anchored: boolean, upTo = Date.now()) {
    const calls: string[] = [];
    const f = (async (url: any, init?: any) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      const u = String(url);
      if (u.includes('/receipts/batches?chain=')) {
        const id = Number(u.split('chain=')[1]);
        return Response.json({ v: 1, chainId: id, contract: ANCHOR_CHAINS[id].contract, upTo, nextAt: Date.now() + 24.5 * 60_000, batches: id === BASE_MAINNET && leaves.length ? [{ leaves, tx: '0x' + hex(64, 'c') }] : [] });
      }
      const body = JSON.parse(init.body);
      if (body.method === 'eth_call') { expect(body.params[0].data.startsWith(ANCHORED_AT)).toBe(true); return Response.json({ jsonrpc: '2.0', id: body.id, result: anchored ? '0x' + (1766880000).toString(16) : '0x0' }); }
      return Response.json({ jsonrpc: '2.0', id: body.id, result: [] });
    }) as typeof fetch;
    return { n: net({ api: 'https://api.example.org/api', fetchImpl: f }), calls };
  }

  it('in a batch and in the contract: yes, with the time from the chain', async () => {
    const r = receipt([{ role: 'user', content: 'q' }], 'a');
    const { n } = fakeNet([leafOf(r.receiptHash)], true);
    const o = await onBase(r, n);
    expect(o.state).toBe('anchored');
    expect(baseWords(o)).toMatch(/^yes, 2025-12-28 00:00 UTC$/);
  });

  it('a fresh answer not in a batch yet: not yet, with the minutes to the next batch', async () => {
    const r = receipt([{ role: 'user', content: 'q' }], 'a');
    const { n } = fakeNet([], true);
    expect(baseWords(await onBase(r, n))).toMatch(/^not yet .*about 25 min/);
  });

  it('a batch the contract does not hold: NO', async () => {
    const r = receipt([{ role: 'user', content: 'q' }], 'a');
    const { n } = fakeNet([leafOf(r.receiptHash)], false);
    expect(baseWords(await onBase(r, n))).toMatch(/^NO: the contract does not hold/);
  });

  it('one changed letter in the kept question: NO, and the chain is not even read', async () => {
    const r = receipt([{ role: 'user', content: 'Buy 2 ETH at market' }], 'Done.');
    const changed = { ...r, content: { ...r.content!, messages: [{ role: 'user', content: 'Buy 3 ETH at market' }] } } as Receipt;
    const { n, calls } = fakeNet([leafOf(r.receiptHash)], true);
    expect(baseWords(await onBase(changed, n))).toMatch(/^NO: the conversation in this file is not the one/);
    expect(calls).toEqual([]);
    expect((await onBase(r, n)).state).toBe('anchored');
  });

  it('r0 unreachable: could not tell, never yes or no', async () => {
    const r = receipt([{ role: 'user', content: 'q' }], 'a');
    const n = net({ api: 'https://api.example.org/api', fetchImpl: (async () => { throw new Error('connect ECONNREFUSED'); }) as any });
    expect(baseWords(await onBase(r, n))).toMatch(/^could not tell/);
  });

  it('a box of many receipts reads each list and each batch root once', async () => {
    const rs = Array.from({ length: 30 }, (_, i) => receipt([{ role: 'user', content: `q${i}` }], 'a'));
    const { n, calls } = fakeNet(rs.map((r) => leafOf(r.receiptHash)), true);
    for (const r of rs) expect((await onBase(r, n)).state).toBe('anchored');
    expect(calls.filter((c) => c.endsWith(`chain=${BASE_MAINNET}`))).toHaveLength(1);
    expect(calls.filter((c) => c.endsWith(`chain=${BASE_SEPOLIA}`))).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith('POST'))).toHaveLength(1);
  });

  it('onceFetch does not keep a failed request', async () => {
    let n = 0;
    const f = onceFetch((async () => { n++; if (n === 1) throw new Error('down'); return new Response('ok'); }) as any);
    await expect(f('https://x.example.org/')).rejects.toThrow('down');
    expect(await (await f('https://x.example.org/')).text()).toBe('ok');
    expect(await (await f('https://x.example.org/')).text()).toBe('ok');
    expect(n).toBe(2);
  });
});
