// SA-clock: a device clock that is behind must not turn a vendor check red; an expired object is never accepted;
// a date failure in a live check names the device clock.
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { verifyNearReport } from '../src/near.ts';
import { verifyDcap } from '../src/dcap.ts';
import { verifyNrasResponse } from '../src/nvidia.ts';
import { bytesToHex, hexToBytes } from '../src/bytes.ts';
import { NOT_BEFORE_SLACK_S, noteClockOnDateErrors, withClockSlack } from '../src/clockSlack.ts';

const dir = new URL('./fixtures/', import.meta.url);
const report = JSON.parse(fs.readFileSync(new URL('near-qwen3.8-27b-ed25519.json', dir), 'utf8'));
const col = JSON.parse(fs.readFileSync(new URL('near-collateral.json', dir), 'utf8'));
const nv = JSON.parse(fs.readFileSync(new URL('nras-qwen.json', dir), 'utf8'));
const NONCE = report.model_attestations[0].request_nonce as string;
const quote = hexToBytes(report.model_attestations?.[0]?.intel_quote ?? report.intel_quote);
const fetchCollateral = async (q: Uint8Array) => col.collateral[bytesToHex(sha256(q))];
const H = 3600, D = 86400;

afterEach(() => { vi.useRealTimers(); });

describe('SA-clock: device clock behind', () => {
  it('Intel: collateral dated up to a day after the device clock passes (failed before: "CRL is not yet valid")', async () => {
    // The recorded CRL was issued about 24 h before capture; 30 h behind would be dated 6 h in the device's future.
    const r = await verifyDcap(quote, fetchCollateral, col.recordedAt - 30 * H);
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
  });
  it('Intel: more than the slack behind still fails', async () => {
    const r = await verifyDcap(quote, fetchCollateral, col.recordedAt - 3 * D);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not yet valid/);
  });
  it('Intel: expired collateral is never accepted (the retry only moves the clock forward)', async () => {
    const r = await verifyDcap(quote, fetchCollateral, col.recordedAt + 40 * D);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/expired/);
  });
  it('NVIDIA: a device clock 15 minutes slow passes (failed before: "token not yet valid")', async () => {
    const v = await verifyNrasResponse(nv.nras, nv.jwks, nv.nonce ?? NONCE, nv.recordedAt - 15 * 60);
    expect(v.ok).toBe(true);
  });
  it('NVIDIA: an expired key certificate fails and says so', async () => {
    await expect(verifyNrasResponse(nv.nras, nv.jwks, nv.nonce ?? NONCE, nv.recordedAt + 2 * D)).rejects.toThrow(/expired/);
  });
  it('NVIDIA: more than the slack behind fails as not yet valid', async () => {
    await expect(verifyNrasResponse(nv.nras, nv.jwks, nv.nonce ?? NONCE, nv.recordedAt - NOT_BEFORE_SLACK_S - 2 * D)).rejects.toThrow(/not yet valid/);
  });
});

describe('SA-clock: retry rule', () => {
  it('retries only not-yet-valid errors, and only forward', async () => {
    const seen: number[] = [];
    const run = async (t: number) => { seen.push(t); return t >= 1000 + NOT_BEFORE_SLACK_S ? 'ok' : 'CRL is not yet valid'; };
    expect(await withClockSlack(run, (r) => (r === 'ok' ? undefined : r), 1000)).toBe('ok');
    expect(seen).toEqual([1000, 1000 + NOT_BEFORE_SLACK_S]);
    const seen2: number[] = [];
    await withClockSlack(async (t) => { seen2.push(t); return 'CRL is expired'; }, (r) => r, 1000);
    expect(seen2).toEqual([1000]);
  });
  it('keeps the first error when the retry also fails', async () => {
    const r = await withClockSlack(async (t) => (t === 1 ? 'TCB info is not yet valid' : 'CRL is expired'), (x) => x, 1);
    expect(r).toBe('TCB info is not yet valid');
  });
});

describe('SA-clock: the panel names the device clock', () => {
  it('a live check with a device clock far behind says what the clock reads', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime((col.recordedAt - 30 * D) * 1000);
    const r = await verifyNearReport(report, { nonce: NONCE, model: 'Qwen/Qwen3.8-27B', fetchCollateral });
    const intel = r.checks.find((c) => c.id === 'intel')!;
    expect(intel.status).toBe('fail');
    expect(intel.detail).toMatch(/CRL is not yet valid\. These dates are compared with this device's clock, which reads 2026-11-19 \d\d:\d\d UTC/);
  });
  it('recorded evidence checked at its own time gets no clock sentence', async () => {
    const r = await verifyNearReport(report, { nonce: NONCE, model: 'Qwen/Qwen3.8-27B', fetchCollateral, now: col.recordedAt - 30 * D });
    expect(r.checks.find((c) => c.id === 'intel')!.detail).not.toMatch(/device's clock/);
  });
  it('only date errors get the sentence, once', () => {
    const cs = [{ status: 'fail', detail: 'CRL is expired' }, { status: 'fail', detail: 'measurement unknown' }, { status: 'pass', detail: 'not yet valid' }];
    noteClockOnDateErrors(cs, 0); noteClockOnDateErrors(cs, 0);
    expect(cs[0].detail!.match(/device's clock/g)).toHaveLength(1);
    expect(cs[1].detail).toBe('measurement unknown');
    expect(cs[2].detail).toBe('not yet valid');
  });
});
