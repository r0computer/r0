import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { parseTdxQuote, tdxModule } from '../src/tdx.ts';

const report = JSON.parse(fs.readFileSync(new URL('./fixtures/near-qwen3.8-27b-ed25519.json', import.meta.url), 'utf8'));
const v4 = new Uint8Array(Buffer.from(report.model_attestations[0].intel_quote, 'hex'));

describe('TDX quote body', () => {
  it('reads the module from v4 quotes and the same fields from v5 quotes (body type and size come first)', () => {
    const a = parseTdxQuote(v4);
    expect(tdxModule(a)).toMatchObject({ id: 'TDX_01', svn: 13 });
    const v5 = new Uint8Array(v4.length + 6);
    v5.set(v4.subarray(0, 48)); v5.set([2, 0, 0x48, 2, 0, 0], 48); v5.set(v4.subarray(48), 54);
    new DataView(v5.buffer).setUint16(0, 5, true);
    const b = parseTdxQuote(v5);
    expect(b).toEqual(a);
  });
});

describe('TD 1.5 report bodies', () => {
  const v5 = (type: number, extra: Uint8Array) => {
    const q = new Uint8Array(v4.length + 6 + extra.length);
    q.set(v4.subarray(0, 48)); new DataView(q.buffer).setUint16(48, type, true);
    q.set(v4.subarray(48, 48 + 584), 54); q.set(extra, 54 + 584); q.set(v4.subarray(48 + 584), 54 + 584 + extra.length);
    new DataView(q.buffer).setUint16(0, 5, true);
    return q;
  };
  it('reads TEE_TCB_SVN2 and MRSERVICETD, and names an in-place module update', () => {
    const extra = new Uint8Array(64); extra.set([0x0e, 0x01, 0x04], 0); extra.fill(0xaa, 16);
    const td = parseTdxQuote(v5(3, extra));
    expect(td.teeTcbSvn2).toBe('0e0104' + '00'.repeat(13));
    expect(td.mrServiceTd).toBe('aa'.repeat(48));
    expect(tdxModule(td)).toMatchObject({ id: 'TDX_01', svn: 13, updated: { id: 'TDX_01', svn: 14 } });
    // no update: all-zero (or equal) TEE_TCB_SVN2
    expect(tdxModule(parseTdxQuote(v5(3, new Uint8Array(64)))).updated).toBeUndefined();
    expect(() => parseTdxQuote(v5(4, new Uint8Array(64)))).toThrow(/body type 4/);
  });
});
