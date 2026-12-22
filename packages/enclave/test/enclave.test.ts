import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import type { AddressInfo } from 'node:net';
import { createEnclave } from '../src/server.ts';
import { verifyOwnEnclave, reportDataFor, type OwnEnclaveDoc } from '../../attest/src/ownEnclave.ts';
import { sealRequest } from '../../attest/src/ehbp.ts';
import { KEM_XWING } from '../../attest/src/hpke.ts';
import { hexToBytes, bytesToHex, enc } from '../../attest/src/bytes.ts';

const COMPOSE = 'c0'.repeat(32), MODEL = 'qwen3-4b';
const NONCE = 'ab'.repeat(32);
const noCollateral = async () => { throw new Error('none'); };
const seen: string[] = [];
let srv: http.Server, base = '';
// fake model server inside the "VM": OpenAI-style SSE
const backend = (async (_u: any, init: any) => {
  seen.push(String(init.body));
  const sse = 'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\ndata: {"choices":[{"delta":{"content":"from the enclave"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
  return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
}) as typeof fetch;

beforeAll(async () => {
  const e = createEnclave({ model: MODEL, backend: 'http://model/v1/chat/completions', compose: COMPOSE, simulated: true, fetchImpl: backend });
  srv = http.createServer((q, s) => { e.handle(q, s); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
afterAll(() => srv.close());

describe('own enclave (simulated)', () => {
  it('attestation binds nonce, sealing key and configuration; shown as simulated, never verified', async () => {
    const doc = await (await fetch(`${base}/attestation?nonce=${NONCE}`)).json() as OwnEnclaveDoc;
    expect(doc.tee).toBe('simulated');
    const v = await verifyOwnEnclave(doc, NONCE, MODEL, { fetchCollateral: noCollateral, published: { compose: [COMPOSE] } });
    expect(v.state).toBe('demo');
    expect(v.checks.find((c) => c.id === 'binding')?.status).toBe('pass');
    expect(v.checks.find((c) => c.id === 'pq')?.status).toBe('pass');
    // replay for another nonce, unpublished configuration, wrong model: failed
    expect((await verifyOwnEnclave(doc, 'cd'.repeat(32), MODEL, { fetchCollateral: noCollateral, published: { compose: [COMPOSE] } })).state).toBe('failed');
    expect((await verifyOwnEnclave(doc, NONCE, MODEL, { fetchCollateral: noCollateral, published: { compose: ['00'.repeat(32)] } })).state).toBe('failed');
    expect((await verifyOwnEnclave(doc, NONCE, 'other', { fetchCollateral: noCollateral, published: { compose: [COMPOSE] } })).state).toBe('failed');
  });
  it('a sealed request is answered sealed; the model server gets plaintext only inside the VM', async () => {
    const doc = await (await fetch(`${base}/attestation?nonce=${NONCE}`)).json() as OwnEnclaveDoc;
    const s = sealRequest(KEM_XWING, hexToBytes(doc.ehbpKey), enc.encode(JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: 'tide tables for Brest' }] })));
    const r = await fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { 'ehbp-encapsulated-key': s.encHex }, body: s.body as any });
    expect(r.status).toBe(200);
    const raw = new Uint8Array(await r.arrayBuffer());
    expect(new TextDecoder().decode(raw)).not.toMatch(/enclave/);
    const text = s.responseOpener(r.headers.get('ehbp-response-nonce')).push(raw, true).map((x) => new TextDecoder().decode(x)).join('');
    expect(text).toMatch(/from the enclave/);
    expect(seen.at(-1)).toMatch(/tide tables/);
  });
  it('refuses unsealed or tampered requests and bad nonces', async () => {
    expect((await fetch(`${base}/v1/chat/completions`, { method: 'POST', body: '{"model":"qwen3-4b","messages":[]}' })).status).toBe(400);
    expect((await fetch(`${base}/attestation?nonce=zz`)).status).toBe(400);
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });
  it('refuses to start without TDX unless the simulation is asked for', () => {
    expect(() => createEnclave({ model: MODEL, backend: 'x', compose: COMPOSE })).toThrow(/configfs-tsm/);
  });
});

describe('own enclave (TDX path, with a real recorded Intel quote)', () => {
  const dir = new URL('../../attest/test/fixtures/', import.meta.url);
  const report = JSON.parse(fs.readFileSync(new URL('near-qwen3.8-27b-ed25519.json', dir), 'utf8'));
  const col = JSON.parse(fs.readFileSync(new URL('near-collateral.json', dir), 'utf8'));
  const fetchCollateral = async (q: Uint8Array) => col.collateral[bytesToHex(sha256(q))];
  it('Intel signature passes, but a quote made for something else fails the binding', async () => {
    const e = createEnclave({ model: MODEL, backend: 'x', compose: COMPOSE, quote: async () => hexToBytes(report.model_attestations[0].intel_quote) });
    const doc = await e.attestation(NONCE);
    const v = await verifyOwnEnclave(doc, NONCE, MODEL, { fetchCollateral, published: { compose: [COMPOSE] }, now: col.recordedAt });
    expect(v.checks.find((c) => c.id === 'intel')?.status).toBe('pass');
    expect(v.checks.find((c) => c.id === 'debug')?.status).toBe('pass');
    expect(v.checks.find((c) => c.id === 'binding')?.status).toBe('fail');
    expect(v.state).toBe('failed');
    expect(reportDataFor(NONCE, doc.ehbpKey, COMPOSE)).toHaveLength(128);
    expect(v.checks.find((c) => c.id === 'compose')?.status).toBe('warn'); // no event log: reported, not measured
  });
  it('with a dstack event log the configuration is checked as measured (RTMR3 replay)', async () => {
    const ma = report.model_attestations[0];
    const events = Array.isArray(ma.info?.tcb_info?.event_log) ? ma.info.tcb_info.event_log : JSON.parse(ma.event_log ?? '[]');
    const { rtmr3Events } = await import('../../attest/src/dstack.ts');
    const measured = rtmr3Events(events)['compose-hash'];
    const e = createEnclave({ model: MODEL, backend: 'x', compose: measured, eventLog: events, quote: async () => hexToBytes(ma.intel_quote) });
    const v = await verifyOwnEnclave(await e.attestation(NONCE), NONCE, MODEL, { fetchCollateral, published: { compose: [measured] }, now: col.recordedAt });
    expect(v.checks.find((c) => c.id === 'eventlog')?.status).toBe('pass');
    expect(v.checks.find((c) => c.id === 'compose')?.status).toBe('pass');
    const bad = await verifyOwnEnclave({ ...(await e.attestation(NONCE)), build: { compose: 'ee'.repeat(32) } }, NONCE, MODEL, { fetchCollateral, published: { compose: ['ee'.repeat(32)] }, now: col.recordedAt });
    expect(bad.checks.find((c) => c.id === 'compose')?.status).toBe('fail');
  });
});

describe('S1-seal forwarder (TDX path, with a real recorded Intel quote)', () => {
  const dir = new URL('../../attest/test/fixtures/', import.meta.url);
  const report = JSON.parse(fs.readFileSync(new URL('near-qwen3.8-27b-ed25519.json', dir), 'utf8'));
  const col = JSON.parse(fs.readFileSync(new URL('near-collateral.json', dir), 'utf8'));
  const fetchCollateral = async (q: Uint8Array) => col.collateral[bytesToHex(sha256(q))];
  it('checks the Intel chain and the boot event log, and refuses a quote made for something else', async () => {
    const { createForwarder } = await import('../src/forwarder.ts');
    const { checkSealDoc } = await import('../../attest/src/shieldSeal.ts');
    const { rtmr3Events } = await import('../../attest/src/dstack.ts');
    const ma = report.model_attestations[0];
    const events = Array.isArray(ma.info?.tcb_info?.event_log) ? ma.info.tcb_info.event_log : JSON.parse(ma.event_log ?? '[]');
    const measured = rtmr3Events(events)['compose-hash'];
    const fw = createForwarder({ compose: measured, eventLog: events, quote: async () => hexToBytes(ma.intel_quote) });
    const doc = { ...(await fw.attestation(NONCE)), provisioned: true };
    expect(doc.tee).toBe('tdx');
    const c = await checkSealDoc(doc, NONCE, { fetchCollateral, published: { compose: [measured] }, now: col.recordedAt });
    expect(c.ok).toBe(false);
    expect(c.problems).toEqual(['quote does not bind this request, key and configuration']); // Intel, debug, event log, compose all pass
    const noLog = await checkSealDoc({ ...doc, eventLog: undefined }, NONCE, { fetchCollateral, published: { compose: [measured] }, now: col.recordedAt });
    expect(noLog.problems).toContain('no boot event log: the configuration is not measured');
  });
});
