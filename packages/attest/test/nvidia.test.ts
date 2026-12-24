import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { verifyNrasResponse } from '../src/nvidia.ts';

const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/nras-qwen.json', import.meta.url), 'utf8'));
const NONCE = '2780481fb72ba95024de553ecc8842d7cf8ec14efe1b7cd7f22992bfd34de03b';

describe('NVIDIA NRAS tokens (recorded real response)', () => {
  it('verifies 8 GPUs for our nonce', async () => {
    const v = await verifyNrasResponse(fx.nras, fx.jwks, NONCE, fx.recordedAt);
    expect(v.ok).toBe(true);
    expect(v.detail).toMatch(/^8 GPUs/);
    expect(v.warn).toBeUndefined(); // U-nvdrv-date: recorded before 2027-01-15, an old driver is information only
    // per-GPU firmware from NVIDIA's signed claims, summarised in the detail
    expect(v.firmware).toHaveLength(8);
    for (const g of v.firmware!) { expect(g.driver).toMatch(/^\d+\.\d+/); expect(g.vbios).toMatch(/^[0-9a-f.]+$/i); }
    expect(v.detail).toMatch(/; driver \d+\.\d+\S*, VBIOS [0-9a-f.]+(; driver \S+ is older than NVIDIA.s fix for CVE-2026-65152 .*)?$|; GPUs differ: /i);
    expect(v.detail).toMatch(/older than NVIDIA.s fix for CVE-2026-65152/); // the recorded response predates the fix
  });
  it('rejects wrong nonce', async () => {
    const v = await verifyNrasResponse(fx.nras, fx.jwks, 'ab'.repeat(32), fx.recordedAt);
    expect(v.ok).toBe(false);
  });
  it('rejects a forged token payload', async () => {
    const t = JSON.parse(JSON.stringify(fx.nras));
    const [h, p, s] = t[0][1].split('.');
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    claims['x-nvidia-overall-att-result'] = true; claims.nbf = 1;
    t[0][1] = [h, Buffer.from(JSON.stringify(claims)).toString('base64url'), s].join('.');
    await expect(verifyNrasResponse(t, fx.jwks, NONCE, fx.recordedAt)).rejects.toThrow(/signature/);
  });
  it('rejects keys not under the pinned NVIDIA certificate', async () => {
    const j = JSON.parse(JSON.stringify(fx.jwks));
    j.keys[0].x5c = [j.keys[0].x5c[0], j.keys[0].x5c[0]];
    await expect(verifyNrasResponse(fx.nras, j, NONCE, fx.recordedAt)).rejects.toThrow(/pinned/);
  });
  it('rejects expired tokens', async () => {
    await expect(verifyNrasResponse(fx.nras, fx.jwks, NONCE, fx.recordedAt + 86400 * 2)).rejects.toThrow();
  });
});
