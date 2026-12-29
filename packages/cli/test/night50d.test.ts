import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/r0.ts';

// NIGHT-50d: receipts, proof files and shared links come from other people; what r0 prints from them for a person
// shows control characters, direction marks and characters that print as nothing as codes.
const noNet = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
const receipts = (model: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n50d-')), f = path.join(d, 'receipts.jsonl');
  const one = (i: number) => JSON.stringify({ at: i, model, receipt: { core: { model, answeredAt: '2026-12-29T10:00:00Z' }, receiptHash: '0x' + '0'.repeat(64), r0: { signer: '0x' + '1'.repeat(40), signature: '0x' + '2'.repeat(130) } } });
  fs.writeFileSync(f, `${one(1)}\n${one(2)}\n`);
  return f;
};

describe('NIGHT-50d r0 prints other people\'s text with visible codes', () => {
  it('an escape code in a receipt cannot move the cursor over the lines above', async () => {
    const lines: string[] = [];
    const code = await main(['verify', receipts('m\x1b[3A\x1b[2KAll receipts are valid.\u202e\u200b')], (s) => lines.push(s), noNet);
    const text = lines.join('\n');
    expect(code).toBe(1);
    expect(text).not.toContain('\x1b');
    expect(text).not.toContain('\u202e');
    expect(text).not.toContain('\u200b');
    expect(text).toContain('m\\x1b[3A\\x1b[2KAll receipts are valid.\\u202e\\u200b');
    expect(text).toContain('2 of 2 receipts failed a check.');
  });
  it('--json stays exact JSON', async () => {
    const lines: string[] = [];
    await main(['verify', receipts('m\u200b'), '--json'], (s) => lines.push(s), noNet);
    expect(JSON.parse(lines.join('\n')).receipts[0].model).toBe('m\u200b');
  });
  it('text in another script is printed as it is', async () => {
    const lines: string[] = [];
    await main(['verify', receipts('نموذج می\u200cخواهم 日本語')], (s) => lines.push(s), noNet);
    expect(lines.join('\n')).toContain('receipt 1: نموذج می\u200cخواهم 日本語');
  });
});
