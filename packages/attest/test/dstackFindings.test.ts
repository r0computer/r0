// Item 145: regression tests from the published dstack attestation findings (Phala, 2026-02-10: QE identity, TCB status
// enforcement, GPU binding, PCCS URL, event-log semantics, PCCS TLS) plus r0's own binding checks. Forged collateral
// (QE identity, TCB info, expiry) is in dcapForgery.test.ts; here the Intel library is replaced so each later check is
// shown to fail on its own, not only because the Intel signature breaks first.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';

const dcap = vi.hoisted(() => ({ result: { ok: true, status: 'UpToDate', advisories: [] as string[] } as any, calls: 0 }));
vi.mock('../src/dcap.ts', async (orig) => ({ ...(await orig<any>()), verifyDcap: async () => { dcap.calls++; return { ...dcap.result, collateral: undefined }; } }));

const { verifyNearReport } = await import('../src/near.ts');
const { strictReason } = await import('../src/strict.ts');

const dir = new URL('./fixtures/', import.meta.url);
const report = JSON.parse(fs.readFileSync(new URL('near-qwen3.8-27b-ed25519.json', dir), 'utf8'));
const NONCE = report.model_attestations[0].request_nonce as string;
const MODEL = 'Qwen/Qwen3.8-27B';
const base = { nonce: NONCE, model: MODEL, fetchCollateral: async () => ({}), now: 1766000000 };
const clone = () => structuredClone(report);
const st = (r: any, id: string) => r.checks.find((c: any) => c.id === id)?.status;
/** Sets the TD debug attribute bit in a v4 TDX quote (hex). */
const debugQuote = (hex: string) => { const i = (48 + 120) * 2; return hex.slice(0, i) + (parseInt(hex.slice(i, i + 2), 16) | 1).toString(16).padStart(2, '0') + hex.slice(i + 2); };

beforeEach(() => { dcap.result = { ok: true, status: 'UpToDate', advisories: [] }; });

describe('U-speed: deployed compose files are fetched beside the quote checks', () => {
  it('fetching starts before the deploy log quote is checked; files are read only from a verified log', async () => {
    const at: number[] = [];
    const fetchComposeFile = async (_r: string, _c: string, _f: string) => { at.push(dcap.calls); return new TextEncoder().encode('services: {}\n'); };
    dcap.calls = 0;
    const r = await verifyNearReport(report, { ...base, fetchComposeFile });
    expect(at.length).toBeGreaterThan(0);
    expect(Math.max(...at)).toBe(0); // before the model quote (1st check) and the deploy log quote (2nd)
    expect(dcap.calls).toBe(2);
    expect(st(r, 'code')).toBe('pass');
    expect(r.checks.find((c) => c.id === 'weights')?.detail).toMatch(/does not match the hash the enclave signed/); // fetched bytes are hash-checked
    // a deploy log that does not verify: its files may have been fetched, but they are not read
    const b = clone(); b.model_attestations[0].compose_manager_attestation.actions_hash = '00'.repeat(32);
    const r2 = await verifyNearReport(b, { ...base, fetchComposeFile });
    expect(st(r2, 'code')).toBe('fail');
    expect(r2.checks.find((c) => c.id === 'weights')?.status).not.toBe('pass');
    expect(r2.checks.find((c) => c.id === 'weights')?.detail).not.toMatch(/does not match/);
  });
});

describe('dstack attestation findings as regression tests (item 145)', () => {
  it('baseline: the recorded report passes every check with the library replaced', async () => {
    const r = await verifyNearReport(report, base);
    expect(r.checks.filter((c) => c.status === 'fail')).toEqual([]);
    for (const id of ['intel', 'debug', 'fresh', 'binding', 'eventlog', 'compose', 'code', 'gpu-nonce']) expect(st(r, id)).toBe('pass');
  });
  it('review 146: the deploy log is kept per enclave instance (app id and instance id from the replayed boot events)', async () => {
    const r = await verifyNearReport(report, base);
    const ev = report.model_attestations[0].info.tcb_info.event_log;
    const get = (n: string) => ev.find((e: any) => e.imr === 3 && e.event === n).event_payload;
    expect(r.identity?.deployLog?.instance).toBe(`${get('app-id')}:${get('instance-id')}`);
    expect(r.identity?.deployLog?.count).toBe(report.model_attestations[0].compose_manager_attestation.actions.length);
  });
  it('TCB status is read explicitly: anything but UpToDate warns, and strict mode refuses it', async () => {
    for (const status of ['OutOfDate', 'SWHardeningNeeded', 'ConfigurationNeeded', 'OutOfDateConfigurationNeeded']) {
      dcap.result = { ok: true, status, advisories: ['INTEL-SA-00837'] };
      const r = await verifyNearReport(report, base);
      expect(st(r, 'intel')).toBe('warn');
      expect(r.checks.find((c) => c.id === 'intel')!.detail).toContain(status);
      expect(strictReason(r)).toBeTruthy();
    }
  });
  it('a revoked TCB, or any library error, fails and stops', async () => {
    dcap.result = { ok: false, advisories: [], error: 'TCB status Revoked' };
    const r = await verifyNearReport(report, base);
    expect(st(r, 'intel')).toBe('fail');
    expect(r.state).toBe('failed');
  });
  it('a debug-mode TD fails, in the model quote and in the deploy log quote', async () => {
    const a = clone(); a.model_attestations[0].intel_quote = debugQuote(a.model_attestations[0].intel_quote);
    const r = await verifyNearReport(a, base);
    expect(st(r, 'debug')).toBe('fail');
    expect(r.state).toBe('failed');
    const b = clone(); const cm = b.model_attestations[0].compose_manager_attestation; cm.quote = debugQuote(cm.quote);
    const r2 = await verifyNearReport(b, base);
    expect(st(r2, 'code')).toBe('fail');
    expect(r2.checks.find((c) => c.id === 'code')!.detail).toMatch(/debug mode/);
    expect(r2.identity?.deployLog).toBeUndefined();
  });
  it('an edited boot event fails the replay (event log is checked against the quote, not trusted)', async () => {
    const a = clone();
    const ev = a.model_attestations[0].info.tcb_info.event_log;
    const i = ev.findIndex((e: any) => e.imr === 3);
    ev[i].digest = ev[i].digest.replace(/^./, (c: string) => (c === '0' ? '1' : '0'));
    const r = await verifyNearReport(a, base);
    expect(st(r, 'eventlog')).toBe('fail');
  });
  it('a second compose-hash event added after boot cannot replace the app identity (U-rtmr3dup)', async () => {
    // An app inside the enclave can extend RTMR3 with its own events. Forge one that names another compose file and
    // make the quote's RTMR3 match (the Intel signature is mocked here), so only the duplicate rule can stop it.
    const { dstackEventDigest, replayRtmrs, sha256Hex } = await import('../src/dstack.ts');
    const a = clone(); const ma = a.model_attestations[0]; const ti = ma.info.tcb_info;
    const fake = ti.app_compose.replace('"docker_compose_file":', '"docker_compose_file": ').concat(' ');
    const ev: any = { imr: 3, event_type: 134217729, event: 'compose-hash', event_payload: sha256Hex(fake), digest: '' };
    ev.digest = dstackEventDigest(ev);
    ti.event_log.push(ev); ti.app_compose = fake;
    const r3 = replayRtmrs(ti.event_log)[3]; const off = (48 + 472) * 2;
    ma.intel_quote = ma.intel_quote.slice(0, off) + r3 + ma.intel_quote.slice(off + 96);
    const r = await verifyNearReport(a, base);
    const evc = r.checks.filter((c) => c.id === 'eventlog');
    expect(evc).toHaveLength(1);
    expect(evc[0].status).toBe('fail');
    expect(evc[0].detail).toMatch(/appears twice/);
    expect(st(r, 'compose')).not.toBe('pass');
    expect(r.state).toBe('failed');
  });
  it('extra app events with other names do not change what r0 reads', async () => {
    const { dstackEventDigest, rtmr3Events } = await import('../src/dstack.ts');
    const ev = structuredClone(report.model_attestations[0].info.tcb_info.event_log);
    const before = rtmr3Events(ev);
    for (const name of ['my-app-ready', 'my-app-ready']) { const e: any = { imr: 3, event_type: 134217729, event: name, event_payload: 'abcd', digest: '' }; e.digest = dstackEventDigest(e); ev.push(e); }
    const after = rtmr3Events(ev);
    expect(after['compose-hash']).toBe(before['compose-hash']);
    expect(after['my-app-ready']).toBe('abcd');
  });
  it('GPU evidence for another nonce fails (CPU-GPU binding by our nonce)', async () => {
    const a = clone(); const p = JSON.parse(a.model_attestations[0].nvidia_payload); p.nonce = 'cd'.repeat(32); a.model_attestations[0].nvidia_payload = JSON.stringify(p);
    const r = await verifyNearReport(a, base);
    expect(st(r, 'gpu-nonce')).toBe('fail');
  });
  it('the deploy log quote must carry our nonce and the same TD', async () => {
    const a = clone(); const cm = a.model_attestations[0].compose_manager_attestation;
    cm.actions = cm.actions.slice(0, -1);
    expect(st(await verifyNearReport(a, base), 'code')).toBe('fail');
    expect(st(await verifyNearReport(report, { ...base, nonce: 'ef'.repeat(32) }), 'code')).toBe('fail');
  });
  it('review 146: a deploy log quote from a TD with another kernel (RTMR1) or configuration fails', async () => {
    const flipAt = (hex: string, off: number) => hex.slice(0, off * 2) + (parseInt(hex.slice(off * 2, off * 2 + 2), 16) ^ 1).toString(16).padStart(2, '0') + hex.slice(off * 2 + 2);
    for (const [field, off] of [['rtmr1', 48 + 376], ['rtmr0', 48 + 328], ['mrConfigId', 48 + 184], ['mrSeam', 48 + 16]] as const) {
      const a = clone(); const cm = a.model_attestations[0].compose_manager_attestation; cm.quote = flipAt(cm.quote, off);
      const r = await verifyNearReport(a, base);
      expect(st(r, 'code')).toBe('fail');
      expect(r.checks.find((c) => c.id === 'code')!.detail).toContain(field);
    }
  });
  it('no caller-chosen PCCS address and no TLS bypass anywhere in the verifier or gateway', () => {
    const src = (p: string) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
    const files = ['../src/dcap.ts', '../src/near.ts', '../../gateway/src/app.ts', '../../gateway/src/statusWatch.ts', '../../gateway/src/registryWatch.ts'];
    for (const f of files) {
      expect(src(f)).not.toMatch(/rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED/);
      expect(src(f)).not.toMatch(/pccsFetcher\([^)]*(query|body|r\.)/);
    }
    expect(src('../src/dcap.ts')).toMatch(/DEFAULT_PCCS = 'https:\/\//);
  });
});
