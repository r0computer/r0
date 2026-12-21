import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { verifyTinfoilDocument } from '../src/tinfoil.ts';

// A real router attestation document recorded on 2026-12-19 (tests/fixtures/tinfoil), checked at that moment.
const fx = (f: string) => readFileSync(new URL(`../../../tests/fixtures/tinfoil/${f}`, import.meta.url), 'utf8');
const doc = fx('router-doc.json');
const meta = JSON.parse(fx('router-doc.meta.json'));
const at = new Date(meta.fetchedAt);

describe('Tinfoil router attestation (recorded document)', () => {
  it('verifies every layer and yields the hybrid post-quantum key', async () => {
    const v = await verifyTinfoilDocument({ host: meta.host, document: doc }, meta.nonce, 'deepseek-v4-1-flash-1214', at);
    expect(v.checks.map((c) => `${c.id}:${c.status}`)).toEqual(['host:pass', 'envelope:pass', 'provenance:pass', 'quote:pass', 'policy:pass', 'amd:warn', 'pq:pass']);
    expect(v.state).toBe('degraded'); // AMD-SB-3059 not fixed on the recorded router
    expect(v.identity?.e2eeKem).toBe('xwing');
    expect(v.identity?.e2eeKey).toHaveLength(1216 * 2);
    expect(v.identity?.teeType).toMatch(/AMD SEV-SNP|Intel TDX/);
    expect(v.identity?.measurement).toMatch(/^[0-9a-f]{64,96}$/);
    expect(v.summary).toMatch(/^Partly verified: .* router v\d/);
  }, 30_000);

  it('fails for a different nonce (replayed document)', async () => {
    const v = await verifyTinfoilDocument({ host: meta.host, document: doc }, '11'.repeat(32), 'm', at);
    expect(v.state).toBe('failed');
    expect(v.identity).toBeUndefined();
  }, 30_000);

  it('fails for a tampered document', async () => {
    const j = JSON.parse(doc);
    const s = JSON.stringify(j).replace(/"report_data":"([0-9a-f])/, (_m, c) => `"report_data":"${c === '0' ? '1' : '0'}`);
    expect(s).not.toBe(JSON.stringify(j));
    const v = await verifyTinfoilDocument({ host: meta.host, document: s }, meta.nonce, 'm', at);
    expect(v.state).toBe('failed');
  }, 30_000);

  it('refuses a router host outside tinfoil.sh even when the document verifies', async () => {
    const v = await verifyTinfoilDocument({ host: 'evil.example', document: doc }, meta.nonce, 'm', at);
    expect(v.checks.find((c) => c.id === 'host')?.status).toBe('fail');
    expect(v.state).toBe('failed');
    expect(v.identity?.host).toBe('');
  }, 30_000);

  it('fails cleanly on garbage', async () => {
    expect((await verifyTinfoilDocument({ host: meta.host, document: '{}' }, meta.nonce, 'm', at)).state).toBe('failed');
    expect((await verifyTinfoilDocument(undefined as any, meta.nonce, 'm', at)).state).toBe('failed');
  });
});
