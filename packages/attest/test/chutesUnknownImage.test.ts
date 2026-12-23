// U-chutespinwatch: a quote Intel signed whose VM image r0 has not pinned is reported by its registers, so the
// gateway can say "the provider moved to a new image" instead of models silently dropping off the list.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { verifyNearReport } from '../src/near.ts';
import { bytesToHex } from '../src/bytes.ts';
import { unknownChutesImage } from '../src/chutesDirect.ts';

vi.mock('../src/chutesMeasurements.ts', () => ({ CHUTES_MEASUREMENTS: [], CHUTES_MEASUREMENTS_READ: '2026-12-23' }));

const dir = new URL('./fixtures/chutes/', import.meta.url);
const load = (f: string) => JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
const GEMMA = 'b7b1b4f3-284f-52f6-99c1-65097fab1ad5';
const ev = load(`chutes-evidence-${GEMMA}.json`), col = load(`collateral-${GEMMA}.json`);
const model = 'chutes/google/gemma-4-26B-A4B-it-TEE';

describe('unknown Chutes VM image', () => {
  it('names the registers of a signed quote that matches no pin', async () => {
    const v = await verifyNearReport({ provider: 'chutes', model, chute_id: GEMMA, evidence: ev.evidence[0] } as any, {
      nonce: '80fbbb86e4969b147194a1f70aff337e0f98db9fb0333277646711cd527e595a', model, now: col.recordedAt, engineBlocks: [],
      fetchCollateral: async (q) => col.collateral[bytesToHex(sha256(q))],
      verifyGpu: async () => ({ ok: true, detail: 'test', by: 'test' }),
    });
    expect(v.checks.find((c) => c.id === 'intel')?.status).toBe('pass');
    const img = unknownChutesImage(v);
    expect(img?.mrtd).toBe('261ce538b435e2d0');
    expect(img?.rtmr3).toMatch(/^[0-9a-f]{16}$/);
  });
  it('says nothing for other failures or a pinned image', () => {
    expect(unknownChutesImage(undefined)).toBeUndefined();
    expect(unknownChutesImage({ checks: [{ id: 'compose', status: 'fail', detail: '8 GPUs for this model (the machine has 4)' }] })).toBeUndefined();
    expect(unknownChutesImage({ checks: [{ id: 'compose', status: 'pass', detail: 'MRTD 261ce538b435e2d0…, RTMR3 5d0daee83876c6e9… match none of the 1' }] })).toBeUndefined();
  });
});
