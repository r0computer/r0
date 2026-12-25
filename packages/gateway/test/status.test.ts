import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StatusWatch, identityFacts } from '../src/statusWatch.ts';
import { MultiUpstream } from '../src/upstream/multi.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { MockEhbpUpstream } from '../src/upstream/mockEhbp.ts';
import { idleUpstream } from '../src/upstream/idle.ts';
import { verifyTinfoilDocument } from '../../attest/src/tinfoil.ts';
import type { Upstream } from '../src/upstream/types.ts';

const doc = fs.readFileSync(new URL('../../../tests/fixtures/tinfoil/router-doc.json', import.meta.url), 'utf8');
const meta = JSON.parse(fs.readFileSync(new URL('../../../tests/fixtures/tinfoil/router-doc.meta.json', import.meta.url), 'utf8'));
const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));

describe('StatusWatch', () => {
  it('records each model and attest-only provider, survives restarts, keeps 7 days', async () => {
    let now = Date.parse('2026-12-19T12:00:00Z');
    const broken: Upstream = { name: 'brk', mode: 'demo', models: () => [{ id: 'brk/x', name: 'Broken', provider: 'brk', credits: 1, context: 1, maxOutput: 1 }], report: async () => ({ status: 502, body: enc({}), contentType: 'x' }), chat: async () => ({ status: 500, contentType: 'x', stream: (async function* () {})() }) };
    const up = new MultiUpstream([
      { id: 'near-ai', name: 'NEAR AI', up: await MockUpstream.create(0) },
      { id: 'tinfoil', name: 'Tinfoil', up: idleUpstream('tinfoil'), publicReport: async () => ({ status: 200, contentType: 'application/json', body: enc({ provider: 'tinfoil', host: meta.host, document: doc }) }) },
      { id: 'b', name: 'B', up: new MockEhbpUpstream(0) },
      { id: 'brk', name: 'Broken', up: broken },
    ]);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-status-')), 'status.json');
    // The recorded document answers its own nonce only, so the fixture check is pinned to that nonce and time.
    const verifyTinfoil = (d: any) => verifyTinfoilDocument(d, meta.nonce, 'router', new Date(meta.fetchedAt));
    const w = new StatusWatch(up, file, { now: () => now, verifyTinfoil });
    await w.runOnce();
    const st = (id: string) => w.targets[id]?.points.at(-1);
    expect(st('demo/llama-sim')?.state).toBe('demo');
    expect(st('demo-b/llama-sim')?.state).toBe('demo');
    expect(st('provider:tinfoil')).toMatchObject({ state: 'degraded', why: 'AMD platform fixes for known SEV-SNP attacks' }); // the recorded router is below AMD-SB-3059
    expect(st('provider:tinfoil')?.m).toMatch(/^[0-9a-f]{16}$/);
    expect(st('brk/x')).toMatchObject({ state: 'unreachable', why: 'status 502' });

    const res = await w.routes()['GET /status']({} as any);
    const body = JSON.parse(JSON.stringify(res.body));
    expect(body.targets.map((t: any) => t.id).sort()).toEqual(['brk/x', 'demo-b/llama-sim', 'demo/llama-sim', 'demo/qwen-sim', 'provider:tinfoil']);
    expect(JSON.stringify(body)).not.toMatch(/document|hpke_key|quote_sig/); // results only, no raw evidence

    // restart: history is kept; old points age out after 7 days
    const w2 = new StatusWatch(up, file, { now: () => now, verifyTinfoil });
    expect(w2.targets['demo/llama-sim'].points).toHaveLength(1);
    const before = fs.readFileSync(file, 'utf8');
    fs.linkSync(file, file + '.old'); // the file is replaced, never written over
    now += 8 * 24 * 3600_000;
    await w2.runOnce();
    expect(fs.readFileSync(file + '.old', 'utf8')).toBe(before);
    expect(fs.readFileSync(file, 'utf8')).not.toBe(before);
    expect(w2.targets['demo/llama-sim'].points).toHaveLength(1);
    expect(w2.targets['demo/llama-sim'].points[0].t).toBe(new Date(now).toISOString());
  }, 30_000);

  it('lists software changes between checks (first sighting is the baseline), keeps them 7 days, and survives restarts', async () => {
    let now = Date.parse('2026-12-19T12:00:00Z');
    let release = 'v0.0.190', measurement = 'aa'.repeat(48);
    const up = new MultiUpstream([
      { id: 'near-ai', name: 'NEAR AI', up: await MockUpstream.create(0) },
      { id: 'tinfoil', name: 'Tinfoil', up: idleUpstream('tinfoil'), publicReport: async () => ({ status: 200, contentType: 'application/json', body: enc({ provider: 'tinfoil', host: meta.host, document: doc }) }) },
    ]);
    // The verifier is injected, so the test controls what each round proves.
    const verifyTinfoil = async (_d: any, nonce: string) => ({ state: 'verified' as const, provider: 'tinfoil', model: 'router', nonce, verifiedAt: new Date(now).toISOString(), checks: [],
      summary: `Verified: AMD SEV-SNP enclave running router ${release}`, identity: { provider: 'tinfoil', model: 'router', teeType: 'sev-snp', rtmr: [], measurement } });
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-status-')), 'status.json');
    const w = new StatusWatch(up, file, { now: () => now, verifyTinfoil });
    const id = 'provider:tinfoil';
    await w.runOnce();
    now += 30 * 60_000; await w.runOnce();
    expect(w.targets[id].changes ?? []).toEqual([]);
    release = 'v0.0.191'; measurement = 'bb'.repeat(48); // the provider shipped a new release
    now += 30 * 60_000; await w.runOnce();
    const ch = w.targets[id].changes!;
    expect(ch.map((c) => c.what).sort()).toEqual(['measurement', 'release']);
    expect(ch.find((c) => c.what === 'release')).toEqual({ t: new Date(now).toISOString(), what: 'release', from: 'v0.0.190', to: 'v0.0.191' });
    now += 30 * 60_000; await w.runOnce();
    expect(w.targets[id].changes).toHaveLength(2); // nothing new
    const body = JSON.parse(JSON.stringify((await w.routes()['GET /status']({} as any)).body));
    expect(body.targets.find((t: any) => t.id === id).changes).toHaveLength(2);
    const w2 = new StatusWatch(up, file, { now: () => now, verifyTinfoil });
    expect(w2.targets[id].changes).toHaveLength(2);
    now += 8 * 24 * 3600_000; await w2.runOnce();
    expect(w2.targets[id].changes).toEqual([]);
    expect(w2.targets[id].seen?.release).toBe('v0.0.191');
  }, 30_000);

  it('a model served by several enclaves does not flap: moving between values seen in the last day is not a change (SA-flap)', async () => {
    let now = Date.parse('2026-12-19T12:00:00Z');
    let measurement = 'aa'.repeat(48);
    const up = new MultiUpstream([
      { id: 'near-ai', name: 'NEAR AI', up: await MockUpstream.create(0) },
      { id: 'tinfoil', name: 'Tinfoil', up: idleUpstream('tinfoil'), publicReport: async () => ({ status: 200, contentType: 'application/json', body: enc({ provider: 'tinfoil', host: meta.host, document: doc }) }) },
    ]);
    const verifyTinfoil = async (_d: any, nonce: string) => ({ state: 'verified' as const, provider: 'tinfoil', model: 'router', nonce, verifiedAt: new Date(now).toISOString(), checks: [],
      summary: 'Verified: router v0.0.191', identity: { provider: 'tinfoil', model: 'router', teeType: 'sev-snp', rtmr: [], measurement } });
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-status-')), 'status.json');
    const w = new StatusWatch(up, file, { now: () => now, verifyTinfoil });
    const id = 'provider:tinfoil';
    const A = 'aa'.repeat(48), B = 'bb'.repeat(48), C = 'cc'.repeat(48);
    const round = async (m: string, gap = 30 * 60_000) => { measurement = m; now += gap; await w.runOnce(); };
    const changes = () => (w.targets[id].changes ?? []).map((c) => `${c.from.slice(0, 2)}>${c.to.slice(0, 2)}`);
    await round(A); await round(B); // a second instance shows up: reported once
    expect(changes()).toEqual(['aa>bb']);
    for (const m of [A, B, A, A, B, A, B]) await round(m); // the provider answers from either instance
    expect(changes()).toEqual(['aa>bb']);
    await round(C); // a value never seen before is a change
    expect(changes()).toEqual(['aa>bb', 'bb>cc']);
    // the set of values survives a restart, and is not part of the public answer
    const w2 = new StatusWatch(up, file, { now: () => now, verifyTinfoil });
    measurement = A; now += 30 * 60_000; await w2.runOnce();
    expect((w2.targets[id].changes ?? []).length).toBe(2);
    const body = JSON.parse(JSON.stringify((await w2.routes()['GET /status']({} as any)).body));
    expect(body.targets.find((t: any) => t.id === id).recent).toBeUndefined();
    // a value last seen more than a day ago (a rollback after an upgrade) is a change again
    measurement = C; now += 30 * 60_000; await w2.runOnce();
    for (let i = 0; i < 50; i++) { now += 30 * 60_000; await w2.runOnce(); }
    measurement = A; now += 30 * 60_000; await w2.runOnce();
    expect((w2.targets[id].changes ?? []).map((c) => `${c.from.slice(0, 2)}>${c.to.slice(0, 2)}`)).toEqual(['aa>bb', 'bb>cc', 'cc>aa']);
  }, 30_000);

  it('lists each enclave variant of the last 7 days with first and last seen, newest first (U-variants)', async () => {
    let now = Date.parse('2026-12-19T12:00:00Z');
    let measurement = 'aa'.repeat(48);
    const up = new MultiUpstream([
      { id: 'near-ai', name: 'NEAR AI', up: await MockUpstream.create(0) },
      { id: 'tinfoil', name: 'Tinfoil', up: idleUpstream('tinfoil'), publicReport: async () => ({ status: 200, contentType: 'application/json', body: enc({ provider: 'tinfoil', host: meta.host, document: doc }) }) },
    ]);
    const verifyTinfoil = async (_d: any, nonce: string) => ({ state: 'verified' as const, provider: 'tinfoil', model: 'router', nonce, verifiedAt: new Date(now).toISOString(), checks: [],
      summary: 'Verified: router v0.0.191', identity: { provider: 'tinfoil', model: 'router', teeType: 'sev-snp', rtmr: [], measurement } });
    const w = new StatusWatch(up, undefined, { now: () => now, verifyTinfoil });
    const id = 'provider:tinfoil';
    const round = async (m: string, gap = 30 * 60_000) => { measurement = m; now += gap; await w.runOnce(); };
    const A = 'aa'.repeat(48), B = 'bb'.repeat(48);
    await round(A); const tA = new Date(now).toISOString();
    await round(B); const tB = new Date(now).toISOString();
    await round(A); const tA2 = new Date(now).toISOString();
    const vs = async () => JSON.parse(JSON.stringify((await w.routes()['GET /status']({} as any)).body)).targets.find((t: any) => t.id === id).variants;
    expect(await vs()).toEqual([{ m: 'aa'.repeat(8), first: tA, last: tA2 }, { m: 'bb'.repeat(8), first: tB, last: tB }]);
    await round(A, 8 * 24 * 3600_000); // B not seen for more than 7 days: gone
    expect((await vs()).map((v: any) => v.m)).toEqual(['aa'.repeat(8)]);
  }, 30_000);

  it("Intel's verdict counts as changed only when two rounds in a row agree (hosts at different TCB levels do not flap)", async () => {
    let now = Date.parse('2026-12-19T12:00:00Z');
    let intel = { status: 'UpToDate', advisories: [] as string[], evaluation: 20 };
    const up = new MultiUpstream([
      { id: 'near-ai', name: 'NEAR AI', up: await MockUpstream.create(0) },
      { id: 'tinfoil', name: 'Tinfoil', up: idleUpstream('tinfoil'), publicReport: async () => ({ status: 200, contentType: 'application/json', body: enc({ provider: 'tinfoil', host: meta.host, document: doc }) }) },
    ]);
    const verifyTinfoil = async (_d: any, nonce: string) => ({ state: 'verified' as const, provider: 'tinfoil', model: 'router', nonce, verifiedAt: new Date(now).toISOString(), checks: [],
      summary: 'Verified: router v0.0.191', identity: { provider: 'tinfoil', model: 'router', teeType: 'tdx', rtmr: [], measurement: 'aa'.repeat(48), intelTcb: intel } });
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-status-')), 'status.json');
    const w = new StatusWatch(up, file, { now: () => now, verifyTinfoil });
    const id = 'provider:tinfoil';
    const round = async (i: typeof intel) => { intel = i; now += 30 * 60_000; await w.runOnce(); };
    const up20 = intel, out20 = { status: 'OutOfDate', advisories: ['INTEL-SA-01436'], evaluation: 20 }, up21 = { status: 'UpToDate', advisories: [], evaluation: 21 };
    await round(up20); await round(out20); await round(up20); await round(out20); await round(up20);
    expect(w.targets[id].changes ?? []).toEqual([]);
    expect(w.targets[id].seen?.intel).toBe('UpToDate, evaluation 20, advisories none');
    await round(up21); expect(w.targets[id].changes ?? []).toEqual([]);
    await round(up21);
    expect(w.targets[id].changes).toEqual([{ t: new Date(now).toISOString(), what: 'intel', from: 'UpToDate, evaluation 20, advisories none', to: 'UpToDate, evaluation 21, advisories none' }]);
    expect(w.targets[id].pending?.intel).toBeUndefined();
  }, 30_000);
});

describe('identity facts', () => {
  it('come only from what a real NEAR verification proved', async () => {
    const { verifyNearReport } = await import('../../attest/src/near.ts');
    const { sha256 } = await import('@noble/hashes/sha2.js');
    const { bytesToHex } = await import('../../attest/src/bytes.ts');
    const report = JSON.parse(fs.readFileSync(new URL('../../attest/test/fixtures/near-qwen3.8-27b-ed25519.json', import.meta.url), 'utf8'));
    const col = JSON.parse(fs.readFileSync(new URL('../../attest/test/fixtures/near-collateral.json', import.meta.url), 'utf8'));
    const v = await verifyNearReport(report, { nonce: report.model_attestations[0].request_nonce, model: 'Qwen/Qwen3.8-27B', now: col.recordedAt, engineBlocks: [],
      fetchCollateral: async (q: Uint8Array) => col.collateral[bytesToHex(sha256(q))] });
    const f = identityFacts(v);
    expect(f.measurement).toBe(v.identity!.measurement);
    expect(f.compose).toBe(v.identity!.composeHash);
    expect(f.deploy).toMatch(/^[0-9a-f]{12} prod\//);
    expect(f.engine).toMatch(/^SGLang [0-9a-f]{12}/);
    expect(identityFacts({ ...v, state: 'failed' })).toEqual({});
    expect(f.gpu).toBeUndefined(); // GPU not checked in this run: no firmware fact
    // the TDX module that ran the TD, from the quote (TEE_TCB_SVN 0d01..: module TDX_01, security version 13)
    expect(v.identity!.tdxModule).toMatchObject({ id: 'TDX_01', svn: 13, teeTcbSvn: '0d0104' + '00'.repeat(13) });
    expect(f.tdx).toMatch(/^TDX_01 SVN 13, MRSEAM 489e585f1c54bc5a$/);
    expect(v.checks.find((c) => c.id === 'intel')!.detail).toMatch(/; TDX module TDX_01 SVN 13, MRSEAM 489e585f1c54…$/);
    // with NVIDIA's recorded signed result for the same nonce, the GPU firmware becomes a tracked fact
    const { verifyNrasResponse } = await import('../../attest/src/nvidia.ts');
    const nras = JSON.parse(fs.readFileSync(new URL('../../attest/test/fixtures/nras-qwen.json', import.meta.url), 'utf8'));
    const g = await verifyNearReport(report, { nonce: report.model_attestations[0].request_nonce, model: 'Qwen/Qwen3.8-27B', now: col.recordedAt, engineBlocks: [],
      fetchCollateral: async (q: Uint8Array) => col.collateral[bytesToHex(sha256(q))], verifyGpu: (_p, n) => verifyNrasResponse(nras.nras, nras.jwks, n, nras.recordedAt) });
    expect(g.identity!.gpuFirmware).toHaveLength(8);
    expect(identityFacts(g).gpu).toMatch(/^driver \S+, VBIOS \S+/);
  });

  it('signs an EAR attestation result per reachable target, verifiable with the published key', async () => {
    const { earFromVerification, signEar, verifyEar, earPublicKey } = await import('../../attest/src/ear.ts');
    const { bytesToHex, randomBytes } = await import('../../attest/src/bytes.ts');
    const sk = bytesToHex(randomBytes(32)), pk = earPublicKey(sk);
    const now = Date.parse('2026-12-19T12:00:00Z');
    const broken: Upstream = { name: 'brk', mode: 'demo', models: () => [{ id: 'brk/x', name: 'Broken', provider: 'brk', credits: 1, context: 1, maxOutput: 1 }], report: async () => ({ status: 502, body: enc({}), contentType: 'x' }), chat: async () => ({ status: 500, contentType: 'x', stream: (async function* () {})() }) };
    const up = new MultiUpstream([
      { id: 'near-ai', name: 'NEAR AI', up: await MockUpstream.create(0) },
      { id: 'tinfoil', name: 'Tinfoil', up: idleUpstream('tinfoil'), publicReport: async () => ({ status: 200, contentType: 'application/json', body: enc({ provider: 'tinfoil', host: meta.host, document: doc }) }) },
      { id: 'brk', name: 'Broken', up: broken },
    ]);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-status-')), 'status.json');
    const verifyTinfoil = (d: any) => verifyTinfoilDocument(d, meta.nonce, 'router', new Date(meta.fetchedAt));
    const w = new StatusWatch(up, file, { now: () => now, verifyTinfoil, ear: { publicKey: pk, sign: (v, iat) => signEar(earFromVerification(v, { build: 't', iat, ttlS: 3600 }), sk) } });
    await w.runOnce();
    const all = (await w.routes()['GET /status/ear']({ query: new URLSearchParams() } as any)).body as any;
    expect(all.publicKey).toBe(pk);
    expect(Object.keys(all.results).sort()).toEqual(['demo/llama-sim', 'demo/qwen-sim', 'provider:tinfoil']); // brk/x was unreachable: no result
    const t = verifyEar(all.results['provider:tinfoil'], pk, now / 1000 + 60);
    expect(t.submods['tinfoil/router'].ear_status).toBe('warning');
    expect(t.submods['tinfoil/router'].ear_trustworthiness_vector.hardware).toBe(32);
    expect(t.submods['tinfoil/router'].ear_verifier_claims.attester_advisory_ids).toEqual(['AMD-SB-3059']);
    expect(verifyEar(all.results['demo/llama-sim'], pk, now / 1000 + 60).ear_status).toBe('warning');
    const one = await w.routes()['GET /status/ear']({ query: new URLSearchParams({ target: 'provider:tinfoil' }) } as any);
    expect(one.headers?.['content-type']).toBe('application/jwt');
    expect((await w.routes()['GET /status/ear']({ query: new URLSearchParams({ target: 'brk/x' }) } as any)).status).toBe(404);
    const listed = ((await w.routes()['GET /status']({} as any)).body as any).targets;
    expect(listed.filter((x: any) => x.ear).map((x: any) => x.id).sort()).toEqual(['demo/llama-sim', 'demo/qwen-sim', 'provider:tinfoil']);
    expect(new StatusWatch(up, file, { ear: { publicKey: pk, sign: () => '' } }).ears['provider:tinfoil']).toBe(all.results['provider:tinfoil']);
  });

  it('serves no signed result for a target no longer checked, nor an expired one (SA-docsrun)', async () => {
    const { earFromVerification, signEar, earPublicKey } = await import('../../attest/src/ear.ts');
    const { bytesToHex, randomBytes } = await import('../../attest/src/bytes.ts');
    const sk = bytesToHex(randomBytes(32)), pk = earPublicKey(sk);
    let now = Date.parse('2026-12-19T12:00:00Z');
    const tinfoil = { id: 'tinfoil', name: 'Tinfoil', up: idleUpstream('tinfoil'), publicReport: async () => ({ status: 200, contentType: 'application/json', body: enc({ provider: 'tinfoil', host: meta.host, document: doc }) }) };
    const near = { id: 'near-ai', name: 'NEAR AI', up: await MockUpstream.create(0) };
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-status-')), 'status.json');
    const opts = { now: () => now, verifyTinfoil: (d: any) => verifyTinfoilDocument(d, meta.nonce, 'router', new Date(meta.fetchedAt)), ear: { publicKey: pk, sign: (v: any, iat: number) => signEar(earFromVerification(v, { build: 't', iat, ttlS: 3600 }), sk) } };
    const ears = async (w: StatusWatch) => Object.keys(((await w.routes()['GET /status/ear']({ query: new URLSearchParams() } as any)).body as any).results).sort();
    const w1 = new StatusWatch(new MultiUpstream([near, tinfoil]), file, opts);
    await w1.runOnce();
    expect(await ears(w1)).toEqual(['demo/llama-sim', 'demo/qwen-sim', 'provider:tinfoil']);
    // Restart without the provider-level check (it now offers models, or left): its old token goes with the next round.
    const w2 = new StatusWatch(new MultiUpstream([near]), file, opts);
    await w2.runOnce();
    expect(await ears(w2)).toEqual(['demo/llama-sim', 'demo/qwen-sim']);
    expect((await w2.routes()['GET /status/ear']({ query: new URLSearchParams({ target: 'provider:tinfoil' }) } as any)).status).toBe(404);
    expect(new StatusWatch(new MultiUpstream([near]), file, opts).ears['provider:tinfoil']).toBeUndefined();
    // A token past its exp is not served, and the list stops calling the target signed.
    now += 3601_000;
    expect(await ears(w2)).toEqual([]);
    expect((await w2.routes()['GET /status/ear']({ query: new URLSearchParams({ target: 'demo/qwen-sim' }) } as any)).status).toBe(404);
    expect((((await w2.routes()['GET /status']({} as any)).body as any).targets as any[]).filter((x) => x.ear)).toEqual([]);
  });
});
