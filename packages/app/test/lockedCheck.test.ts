// U4: a model check started on the lock screen cannot compare your other devices' key log heads (they are in the
// vault). verifyModel must apply that comparison once the vault is open, before the result can be used to send.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = { unlocked: false, devices: { id: 'devices', label: 'Your other devices saw the same key log', status: 'pass', by: 'your browser' } as any, deviceRuns: 0 };
vi.mock('../src/lib/vault.ts', () => ({ isUnlocked: () => state.unlocked }));
vi.mock('../src/lib/deviceHeads.ts', () => ({
  devicesCheck: async () => { if (!state.unlocked) return undefined; state.deviceRuns++; return state.devices; },
}));
vi.mock('../src/lib/lastChecks.ts', () => ({ rememberCheck: () => {} }));
vi.mock('../src/lib/api.ts', () => ({ API: '/api', ohttp: () => ({}) }));
vi.mock('../../attest/src/ohttp.ts', () => ({ serializeKeyConfig: () => new Uint8Array(1) }));
vi.mock('../../attest/src/keyLogCheck.ts', () => ({
  KEYLOG_LABEL: 'Key log',
  checkKeyLog: async () => ({ ok: true, check: { id: 'keylog', label: 'Key log', status: 'pass', by: 'your browser' } }),
}));
vi.mock('../../attest/src/witness.ts', () => ({ TRUSTED_WITNESSES: [], KEYLOG_ORIGIN: 'x', witnessCheck: () => undefined }));
vi.mock('../../attest/src/mock.ts', () => ({
  verifyMockReport: (_d: unknown, nonce: string, model: string) => ({ state: 'verified', provider: 'p', model, nonce, verifiedAt: new Date().toISOString(), summary: 'ok', checks: [] }),
  verifyMockEhbpReport: () => { throw new Error('unused'); },
}));
vi.mock('../../attest/src/client.ts', () => ({
  gatewayKeyFor: () => ({}),
  ohttpFetch: async () => { throw new Error('unused'); },
  collect: async () => new Uint8Array(),
  fetchReport: async () => ({ mock: true }),
  ohttpJson: async (_o: unknown, _m: string, path: string) => {
    if (path === '/keylog/head') return { status: 200, data: { size: 1, root: 'ab'.repeat(32), at: '2026-12-20T00:00:00Z' } };
    if (path.startsWith('/keylog/entries')) return { status: 200, data: { entries: [{ kind: 'x' }] } };
    return { status: 404, data: null };
  },
}));
vi.stubGlobal('fetch', async () => ({ ok: false, json: async () => ({}) }));
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });

const cfg = { provider: 'p', receiptSigner: '0x' + '11'.repeat(20), issuerKey: 'k', chain: { note: '' } } as any;

describe('lock-screen model check (U4)', () => {
  beforeEach(async () => {
    state.unlocked = false; state.deviceRuns = 0;
    (await import('../src/lib/keyLog.ts')).forgetKeyLog();
  });

  it('runs the devices comparison after unlock and a contradiction stops sending', async () => {
    const { verifyModel } = await import('../src/lib/verify.ts');
    const early = await verifyModel(cfg, 'm1', true);
    expect(early.state).toBe('verified');
    expect(early.checks.some((c) => c.id === 'devices')).toBe(false);
    expect(state.deviceRuns).toBe(0);
    // still locked: the cached result is returned as it is (labels only; sending needs an open vault anyway)
    expect(await verifyModel(cfg, 'm1')).toBe(early);
    state.unlocked = true;
    state.devices = { id: 'devices', label: 'Your other devices saw the same key log', status: 'fail', detail: 'split', by: 'your browser' };
    const after = await verifyModel(cfg, 'm1');
    expect(state.deviceRuns).toBe(1);
    expect(after.state).toBe('failed');
    expect(after.summary).toMatch(/other device saw a different key log/);
    expect(after.checks.find((c) => c.id === 'devices')?.status).toBe('fail');
  });

  it('adds a passing devices row once and keeps the result verified', async () => {
    const { verifyModel } = await import('../src/lib/verify.ts');
    await verifyModel(cfg, 'm2', true);
    state.unlocked = true;
    state.devices = { id: 'devices', label: 'Your other devices saw the same key log', status: 'pass', by: 'your browser' };
    const [a, b] = await Promise.all([verifyModel(cfg, 'm2'), verifyModel(cfg, 'm2')]);
    expect(a).toBe(b);
    expect(a.state).toBe('verified');
    expect(a.checks.filter((c) => c.id === 'devices')).toHaveLength(1);
    expect(state.deviceRuns).toBe(1);
    await verifyModel(cfg, 'm2');
    expect(state.deviceRuns).toBe(1); // not repeated
  });

  it('a check made with the vault open is used directly', async () => {
    state.unlocked = true;
    const { verifyModel } = await import('../src/lib/verify.ts');
    const v = await verifyModel(cfg, 'm3', true);
    expect(v.checks.some((c) => c.id === 'devices')).toBe(true);
    const runs = state.deviceRuns;
    expect(await verifyModel(cfg, 'm3')).toBe(v);
    expect(state.deviceRuns).toBe(runs);
  });

  it('U-speed: a check is renewed shortly before it runs out, with a new nonce, once at a time', async () => {
    state.unlocked = true;
    const { verifyModel, needsRenewal, renewCheck, RENEW_MARGIN_MS } = await import('../src/lib/verify.ts');
    const { CHECK_MAX_AGE_MS } = await import('../src/lib/freshness.ts');
    expect(needsRenewal('m9')).toBe(true); // never checked
    const v = await verifyModel(cfg, 'm9', true);
    const at = Date.parse(v.verifiedAt);
    expect(needsRenewal('m9', at + 60_000)).toBe(false);
    expect(renewCheck(cfg, 'm9', at + 60_000)).toBeUndefined();
    const due = at + CHECK_MAX_AGE_MS - RENEW_MARGIN_MS;
    expect(needsRenewal('m9', due - 1)).toBe(false);
    expect(needsRenewal('m9', due)).toBe(true);
    const p = renewCheck(cfg, 'm9', due)!;
    expect(p).toBeInstanceOf(Promise);
    expect(needsRenewal('m9', due)).toBe(false); // one renewal at a time
    expect(renewCheck(cfg, 'm9', due)).toBeUndefined();
    const w = await p;
    expect(w.nonce).not.toBe(v.nonce);
    expect(await verifyModel(cfg, 'm9')).toBe(w); // the next message uses the renewed check
  });

  it('U-speed: a test may renew earlier, never later', async () => {
    const { renewMargin, RENEW_MARGIN_MS } = await import('../src/lib/verify.ts');
    const { CHECK_MAX_AGE_MS } = await import('../src/lib/freshness.ts');
    const set = (v: string | null) => vi.stubGlobal('localStorage', { getItem: () => v, setItem: () => {} });
    set(null); expect(renewMargin()).toBe(RENEW_MARGIN_MS);
    set('1000'); expect(renewMargin()).toBe(RENEW_MARGIN_MS); // smaller: ignored
    set('-5'); expect(renewMargin()).toBe(RENEW_MARGIN_MS);
    set('99999999'); expect(renewMargin()).toBe(CHECK_MAX_AGE_MS);
    set('abc'); expect(renewMargin()).toBe(RENEW_MARGIN_MS);
    set(null);
  });
});
