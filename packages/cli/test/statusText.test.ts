import { describe, it, expect } from 'vitest';
import { statusLines } from '../src/statusText.ts';

const now = Date.parse('2026-12-25T08:00:00Z');
const targets: any[] = [
  { id: 'q', name: 'Qwen 3.8 27B', provider: 'near-ai', kind: 'model', points: [{ t: '2026-12-25T07:30:00Z', state: 'verified' }],
    changes: [
      { t: '2026-12-24T06:16:37Z', what: 'gpu', from: 'driver 595.58.03, VBIOS 96.00.D9.00.02', to: 'driver 595.58.03, VBIOS 96.00.CF.00.02' },
      { t: '2026-12-24T06:16:37Z', what: 'engine', from: 'SGLang e7470ad52dec, vLLM e7470ad52dec', to: 'SGLang cfe77767eb3a, vLLM cfe77767eb3a' },
      { t: '2026-12-24T06:16:37Z', what: 'measurement', from: 'ba'.repeat(32), to: 'a3'.repeat(32) },
    ] },
  { id: 'provider:tinfoil', name: 'Tinfoil', provider: 'tinfoil', kind: 'provider', points: [{ t: '2026-12-20T20:59:00Z', state: 'degraded', why: 'AMD platform fixes for known SEV-SNP attacks' }] },
];

describe('NIGHT-4c: r0 status lines', () => {
  const text = statusLines({ mode: 'live', lastRun: '2026-12-25T07:31:00Z', targets }, now).join('\n');
  it('shows the part of a change that changed', () => {
    expect(text).toContain('VBIOS 96.00.D9.00.02 to driver 595.58.03, VBIOS 96.00.CF.00.02');
    expect(text).toContain('from SGLang e7470ad52dec, vLLM e7470ad52dec to SGLang cfe77767eb3a, vLLM cfe77767eb3a');
    expect(text).toMatch(/Enclave measurement changed from (ba)+…(ba)+ to (a3)+…(a3)+$/m); // long hashes shortened, both ends kept
  });
  it('a target with no check in the last day says so, not "0 of 0"', () => {
    expect(text).not.toContain('0 of 0');
    expect(text).toContain('none        Tinfoil (tinfoil, router attestation): no check in the last 24 h; last check 2026-12-20 20:59 UTC: degraded (AMD platform fixes for known SEV-SNP attacks)');
    expect(text).toContain('verified    Qwen 3.8 27B (near-ai): verified in 1 of 1 checks in 24 h');
  });
});
