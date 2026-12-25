import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256 } from '@noble/hashes/sha2.js';
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader } from '@x402/core/http';
import { parseCheckInput, runMachineCheck, CheckNotRun, type CheckDeps } from '../src/machineCheck.ts';
import { checkSaleRoutes } from '../src/checkSale.ts';
import { Main2Guard } from '../src/main2.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { NRAS_URL, NRAS_JWKS } from '../src/fullCheck.ts';
import { verifyMachineCheck, buildMachineCheck, signMachineCheck, canonicalJson, type SignedMachineCheck } from '../../attest/src/machineCheck.ts';
import { bytesToHex } from '../../attest/src/bytes.ts';
import { fullAuth } from './helpers.ts';

const fx = new URL('../../attest/test/fixtures/', import.meta.url);
const report = JSON.parse(fs.readFileSync(new URL('near-qwen3.8-27b-ed25519.json', fx), 'utf8'));
const col = JSON.parse(fs.readFileSync(new URL('near-collateral.json', fx), 'utf8'));
const nras = JSON.parse(fs.readFileSync(new URL('nras-qwen.json', fx), 'utf8'));
const NONCE = report.model_attestations[0].request_nonce as string;
const MODEL = 'Qwen/Qwen3.8-27B';
const SECRET = '11'.repeat(32);
const enc = (x: unknown) => new TextEncoder().encode(JSON.stringify(x));

/** A NEAR model whose report is the recorded real one; Intel and NVIDIA answer from the recording. */
function realDeps(over: Partial<CheckDeps> = {}): CheckDeps & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    upstream: {
      models: () => [{ id: MODEL, name: 'Qwen', provider: 'near-ai', credits: 1, context: 1, maxOutput: 1 }],
      report: async (_m, n) => (n === NONCE ? { status: 200, contentType: 'application/json', body: enc(report) } : { status: 500, contentType: 'application/json', body: enc({}) }),
    },
    engineBlocks: () => [],
    amdKds: async () => { throw new Error('no AMD here'); },
    fetchCollateral: async (q) => col.collateral[bytesToHex(sha256(q))],
    fetchImpl: (async (u: string) => { asked.push(String(u)); return new Response(JSON.stringify(u === NRAS_URL ? nras.nras : u === NRAS_JWKS ? nras.jwks : {}), { status: 200 }); }) as any,
    nowS: () => col.recordedAt,
    build: 'test', secret: () => SECRET,
    ...over,
  };
}

describe('X402-check: the machine check', () => {
  it('reads only model, nonce and report; refuses URLs, unknown models, demo reports and a report without its nonce', () => {
    const known = (m: string) => m === MODEL;
    expect(parseCheckInput(enc({ model: MODEL }), known)).toEqual({ mode: 'model', model: MODEL });
    expect(parseCheckInput(enc({ model: MODEL, nonce: NONCE.toUpperCase() }), known)).toEqual({ mode: 'model', model: MODEL, nonce: NONCE });
    expect(parseCheckInput(enc({ model: MODEL, url: 'http://169.254.169.254/' }), known)).toMatch(/unknown field: url.*never fetches a URL/);
    expect(parseCheckInput(enc({ model: 'anthropic/claude' }), known)).toMatch(/does not list/);
    expect(parseCheckInput(enc({ model: MODEL, nonce: 'abc' }), known)).toMatch(/64 hex/);
    expect(parseCheckInput(enc({ model: MODEL, report }), known)).toMatch(/nonce/);
    expect(parseCheckInput(enc({ model: 'any/model', nonce: NONCE, report }), known)).toMatchObject({ mode: 'evidence', model: 'any/model', nonce: NONCE });
    expect(parseCheckInput(enc({ model: MODEL, evidence: { kind: 'r0-attestation-evidence', nonce: NONCE, report } }), known)).toMatchObject({ mode: 'evidence', nonce: NONCE });
    expect(parseCheckInput(enc({ model: MODEL, nonce: NONCE, report: { mock: true } }), known)).toMatch(/simulated/);
    expect(parseCheckInput(enc({ model: MODEL, nonce: NONCE, report: { mock: true } }), known, true)).toMatchObject({ mode: 'evidence' });
    expect(parseCheckInput(new TextEncoder().encode('nope'), known)).toMatch(/send JSON/);
    expect(parseCheckInput(new Uint8Array(1_000_001), known)).toMatch(/larger/);
  });

  it('a real NEAR report: every check signed, and the caller repeats them offline with the same outcomes', async () => {
    const d = realDeps();
    const s = await runMachineCheck({ mode: 'model', model: MODEL, nonce: NONCE }, d);
    expect(s.check.input).toMatchObject({ mode: 'model', model: MODEL, provider: 'near-ai', nonce: NONCE, nonceFrom: 'caller' });
    expect(s.check.result.state).not.toBe('failed');
    expect(s.check.checks.find((c) => c.id === 'intel')?.outcome).toBe('passed');
    expect(s.check.checks.find((c) => c.id === 'gpu')?.outcome).toBe('passed');
    expect(s.check.evidence.nras).toBeTruthy();
    expect(Object.keys(s.check.evidence.collateral ?? {}).length).toBeGreaterThan(0);
    expect(d.asked.every((u) => u === NRAS_URL || u === NRAS_JWKS)).toBe(true); // nothing else was fetched
    // over the wire and back (the caller has only the JSON)
    const got: SignedMachineCheck = JSON.parse(JSON.stringify(s));
    const v = await verifyMachineCheck(got, { key: s.signature.key });
    expect(v.mismatches).toEqual([]);
    expect(v).toMatchObject({ signature: true, keyPinned: true, consistent: true, ok: true });
    expect(v.replayed?.state).toBe(s.check.result.state);
  });

  it('a changed outcome, changed evidence or another key is caught', async () => {
    const s = await runMachineCheck({ mode: 'evidence', model: MODEL, nonce: NONCE, report }, realDeps());
    expect(s.check.input.mode).toBe('evidence');
    const flip: SignedMachineCheck = JSON.parse(JSON.stringify(s));
    const i = flip.check.checks.findIndex((c) => c.outcome !== 'passed');
    if (i >= 0) flip.check.checks[i].outcome = 'passed';
    else flip.check.checks[0].outcome = 'failed';
    expect((await verifyMachineCheck(flip)).signature).toBe(false);
    // re-signed by someone else after the change: signature fine for THEIR key, but not r0's, and the counts disagree
    const forged = signMachineCheck(flip.check, '22'.repeat(32));
    const fv = await verifyMachineCheck(forged, { key: s.signature.key });
    expect(fv.keyPinned).toBe(false);
    expect(fv.ok).toBe(false);
    // a forger who also fixes the counts is caught by the offline replay
    const c2 = JSON.parse(JSON.stringify(s.check));
    const t = c2.checks.find((c: any) => c.id === 'intel'); t.outcome = 'failed';
    c2.result.passed--; c2.result.failed++;
    const rv = await verifyMachineCheck(signMachineCheck(c2, SECRET));
    expect(rv.signature).toBe(true);
    expect(rv.mismatches.join(' ')).toMatch(/intel: failed \(signed\) -> passed \(here\)/);
    expect(rv.ok).toBe(false);
    // changed evidence: the quote no longer verifies here
    const bad = JSON.parse(JSON.stringify(s.check));
    const q = bad.evidence.report.model_attestations[0].intel_quote as string;
    bad.evidence.report.model_attestations[0].intel_quote = q.slice(0, 200) + (q[200] === '0' ? '1' : '0') + q.slice(201);
    const bv = await verifyMachineCheck(signMachineCheck(bad, SECRET));
    expect(bv.ok).toBe(false);
    expect(bv.mismatches.length).toBeGreaterThan(0);
  });

  it('"not checked" is its own outcome, never counted as passed', () => {
    const v: any = { state: 'verified', summary: 's', provider: 'p', model: 'm', nonce: NONCE, verifiedAt: '2026-12-25T00:00:00Z', checks: [
      { id: 'a', label: 'A', status: 'pass', by: 'x' }, { id: 'b', label: 'B', status: 'skip', by: 'x' }, { id: 'c', label: 'C', status: 'warn', by: 'x' }] };
    const ev: any = { v: 1, kind: 'r0-attestation-evidence', format: 'mock', provider: 'p', model: 'm', nonce: NONCE, capturedAt: '2026-12-25T00:00:00Z', report: {} };
    const c = buildMachineCheck(v, { mode: 'model', nonceFrom: 'r0', evidence: ev, engineBlocks: [], build: 't' });
    expect(c.checks.map((x) => x.outcome)).toEqual(['passed', 'not checked', 'warning']);
    expect(c.result).toMatchObject({ passed: 1, notChecked: 1, warnings: 1, failed: 0 });
  });

  it('canonical JSON does not depend on key order', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: undefined, e: null }] })).toBe('{"a":[{"d":2,"e":null}],"b":1}');
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });

  it('a provider that does not hand out its report is a check that did not run', async () => {
    const d = realDeps({ upstream: { models: () => [], report: async () => ({ status: 503, contentType: 'application/json', body: enc({}) }) } });
    await expect(runMachineCheck({ mode: 'model', model: MODEL }, d)).rejects.toBeInstanceOf(CheckNotRun);
  });
});

// --------------------------------------------------------------------------------------------------------------
// The paid call

const PAY_TO = '0x' + '11'.repeat(20);
let txN = 0;
function facilitator(settle: () => Promise<any> = async () => ({ success: true, transaction: txN++ ? `0xtx${txN}` : '0xtx', network: 'eip155:84532', payer: '0x' + '22'.repeat(20) })) {
  return {
    calls: [] as string[],
    async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} } as any; },
    async verify() { this.calls.push('verify'); return { isValid: true, payer: '0x' + '22'.repeat(20) } as any; },
    async settle() { this.calls.push('settle'); return settle(); },
  };
}
const post = (body: unknown, headers: Record<string, string> = {}) => ({ method: 'POST', path: '/check', query: new URLSearchParams(), headers, body: typeof body === 'string' ? new TextEncoder().encode(body) : enc(body), via: 'direct' as const, ip: '203.0.113.' + Math.floor(Math.random() * 250) });

async function setup(o: { settle?: () => Promise<any>; up?: MockUpstream | any; limits?: any } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-check-'));
  const up = o.up ?? await MockUpstream.create(0);
  const fac = facilitator(o.settle);
  const cap = new Main2Guard(path.join(dir, 'ledger.jsonl'), path.join(dir, 'off'), Date.now, o.limits ?? { walletUsdPerDay: 0.5, totalUsdPerDay: 5 }, 'Paid checks', 'checks');
  const routes = checkSaleRoutes({ deps: { upstream: up, engineBlocks: () => [], amdKds: async () => new Uint8Array(), build: 't', secret: () => SECRET }, publicKey: 'k', payTo: PAY_TO, cap, dir: path.join(dir, 'jobs'), demo: true, facilitator: fac as any });
  const probe: any = await routes['POST /check'](post(''));
  const pr = decodePaymentRequiredHeader(probe.headers['payment-required']);
  const pay = (a: { from?: string; nonce?: string } = {}) => ({ 'payment-signature': encodePaymentSignatureHeader({ x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: fullAuth(pr.accepts[0], a) }, resource: pr.resource } as any) });
  return { routes, fac, cap, probe, pr, pay, dir };
}

describe('X402-check: paid with one x402 call', () => {
  it('402 first; pays 0.01 test USDC; settles only after the result; the same payment returns the same result', async () => {
    const { routes, fac, probe, pr, pay, cap } = await setup();
    expect(probe.status).toBe(402);
    expect(pr.accepts[0]).toMatchObject({ network: 'eip155:84532', amount: '10000', payTo: PAY_TO });
    expect(pr.resource.url).toBe('https://app.r0.computer/api/check');
    const h = pay();
    const ok: any = await routes['POST /check'](post({ model: 'demo/llama-sim' }, h));
    expect(ok.status).toBe(200);
    expect(fac.calls).toEqual(['verify', 'settle']);
    expect(ok.body.check.result.state).toBe('demo');
    expect(ok.body.check.input.nonceFrom).toBe('r0');
    expect(ok.body.payment).toEqual({ network: 'eip155:84532', testNetwork: true, tx: '0xtx' });
    expect(ok.headers['payment-response']).toBeTruthy();
    const v = await verifyMachineCheck(JSON.parse(JSON.stringify(ok.body)));
    expect(v.ok).toBe(true);
    // same payment, same request: same result, nothing verified or settled again
    const again: any = await routes['POST /check'](post({ model: 'demo/llama-sim' }, h));
    expect(again.status).toBe(200);
    expect(again.body.check).toEqual(ok.body.check);
    expect(fac.calls).toEqual(['verify', 'settle']);
    // same payment, another request: refused
    const other: any = await routes['POST /check'](post({ model: 'demo/qwen-sim' }, h));
    expect(other.status).toBe(402);
    expect(other.body.error).toMatch(/another request/);
    expect(cap.ledger()).toHaveLength(1);
    expect(cap.ledger()[0]).toMatchObject({ usd: 0.01, tx: '0xtx', credits: 0 });
  });

  it('a bad request, or a check that cannot run, costs nothing and is not settled', async () => {
    const up = await MockUpstream.create(0);
    let down = false;
    const flaky = { models: () => up.models(), report: (m: string, n: string) => (down ? Promise.resolve({ status: 503, contentType: 'application/json', body: enc({}) }) : up.report(m, n)) };
    const { routes, fac, pay, cap } = await setup({ up: flaky });
    const bad: any = await routes['POST /check'](post({ model: 'demo/llama-sim', url: 'http://x' }, pay()));
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/Nothing was charged/);
    expect(fac.calls).toEqual([]);
    down = true;
    const nr: any = await routes['POST /check'](post({ model: 'demo/llama-sim' }, pay()));
    expect(nr.status).toBe(502);
    expect(nr.body.error).toMatch(/nothing was charged/i);
    expect(fac.calls).toEqual(['verify']);
    expect(cap.ledger()).toHaveLength(0);
    // the reservation was released: the wallet can still use its whole day
    expect(typeof cap.reserve('0x' + '22'.repeat(20), 0.5)).toBe('object');
  });

  it('a settlement refused gives no result; an unclear one is settled when the same request comes again', async () => {
    const refused = await setup({ settle: async () => ({ success: false, errorReason: 'insufficient_funds' }) });
    const r: any = await refused.routes['POST /check'](post({ model: 'demo/llama-sim' }, refused.pay()));
    expect(r.status).toBe(402);
    expect(r.body.check).toBeUndefined();
    expect(refused.cap.ledger()).toHaveLength(0);
    let n = 0;
    const unclear = await setup({ settle: async () => { if (n++ === 0) throw new Error('socket hang up'); return { success: true, transaction: '0xlate', network: 'eip155:84532' }; } });
    const h = unclear.pay();
    const first: any = await unclear.routes['POST /check'](post({ model: 'demo/llama-sim' }, h));
    expect(first.status).toBe(503);
    expect(first.body.check).toBeUndefined();
    const second: any = await unclear.routes['POST /check'](post({ model: 'demo/llama-sim' }, h));
    expect(second.status).toBe(200);
    expect(second.body.payment.tx).toBe('0xlate');
    expect(unclear.fac.calls.filter((c) => c === 'verify')).toHaveLength(1); // the check ran once
    expect(unclear.cap.ledger()).toHaveLength(1);
  });

  it('daily limit per wallet', async () => {
    const { routes, pay } = await setup({ limits: { walletUsdPerDay: 0.02, totalUsdPerDay: 5 } });
    for (let i = 0; i < 2; i++) expect(((await routes['POST /check'](post({ model: 'demo/llama-sim' }, pay()))) as any).status).toBe(200);
    const third: any = await routes['POST /check'](post({ model: 'demo/llama-sim' }, pay()));
    expect(third.status).toBe(429);
    expect(third.body.error).toMatch(/USD of checks per UTC day/);
  });

  it('GET /check says what it takes, costs and that r0 ran it', async () => {
    const { routes } = await setup();
    const g: any = await routes['GET /check']({ method: 'GET', path: '/check', query: new URLSearchParams(), headers: {}, body: new Uint8Array(), via: 'direct' });
    expect(g.body).toMatchObject({ price: '$0.01', testNetwork: true, network: 'eip155:84532' });
    expect(g.body.note).toMatch(/r0 ran this check on its server.*verify the evidence yourself/);
  });
});
