// NIGHT-1j: a provider that keeps refusing messages as overloaded (GLM 5.3 Flash at NEAR, 2026-12-23..25).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { BusyBoard, BUSY_FOR_MS, providerFailed } from '../src/providerBusy.ts';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';
import { pickDefault } from '../src/defaultModel.ts';

const H = 3600_000;
describe('busy board', () => {
  it('counts 429 and 5xx, ignores other refusals, marks after three failures in a row, one answer clears it', () => {
    expect([providerFailed(200), providerFailed(429), providerFailed(503), providerFailed(410), providerFailed(400)]).toEqual([false, true, true, undefined, undefined]);
    let t = Date.parse('2026-12-23T07:01:30Z');
    const b = new BusyBoard(undefined, () => t);
    b.note('m', 429); b.note('m', 410); b.note('m', 429);
    expect(b.busy('m')).toBeUndefined();
    t += 20 * 60_000; b.note('m', 502);
    expect(b.busy('m')).toEqual({ since: '2026-12-23T07:00:00.000Z', fails: 3 });
    expect(b.mark([{ id: 'm', name: 'M' }, { id: 'n', name: 'N' }])).toEqual([{ id: 'm', name: 'M', busy: { since: '2026-12-23T07:00:00.000Z', fails: 3 } }, { id: 'n', name: 'N' }]);
    b.note('m', 200);
    expect(b.busy('m')).toBeUndefined();
  });
  it('the mark ends BUSY_FOR after the latest failure, and survives a restart', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'busy-')), 'provider-busy.json');
    let t = Date.parse('2026-12-25T10:31:00Z');
    const b = new BusyBoard(file, () => t);
    for (let i = 0; i < 4; i++) { b.note('z-ai/glm-5.3-flash', 429); t += H; }
    expect(b.busy('z-ai/glm-5.3-flash')?.fails).toBe(4);
    const again = new BusyBoard(file, () => t);
    expect(again.busy('z-ai/glm-5.3-flash')).toEqual({ since: '2026-12-25T10:00:00.000Z', fails: 4 });
    t += BUSY_FOR_MS;
    expect(again.busy('z-ai/glm-5.3-flash')).toBeUndefined();
    expect(fs.readFileSync(file, 'utf8')).not.toMatch(/ip|token|credit/i);
  });
  it('the default model is never a busy one', () => {
    expect(pickDefault([{ id: 'Qwen/Qwen3.6-35B-A3B-FP8' }, { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017' }].filter((m) => m.id !== 'Qwen/Qwen3.6-35B-A3B-FP8'), undefined, '')).toBe('deepseek-ai/DeepSeek-V4.1-Flash-1017');
  });
});

describe('chat route with an overloaded provider', () => {
  it("answers 503 with a plain sentence, gives the credits back, marks the model in /config and keeps it out of the default", async () => {
    setLogSink(() => {});
    const up = await MockUpstream.create(0);
    const model = up.models()[0];
    let status = 429;
    (up as any).chat = async () => status === 200 ? { status, contentType: 'text/event-stream', stream: (async function* () { yield new TextEncoder().encode('data: [DONE]\n\n'); })() } : ({ status, contentType: 'application/json', stream: (async function* () { yield new TextEncoder().encode('{"error":{"message":"The service is temporarily overloaded. Please retry with exponential backoff."}}'); })() });
    const issuer = await CreditIssuer.create();
    const app = createApp({ upstream: up, issuer, gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 50, relayLimitPerMin: 1000, maxBody: 100_000 });
    const req = (p: string, body: unknown, headers: Record<string, string> = {}, method = 'POST') => app.handle({ method, path: p, query: new URLSearchParams(), headers, body: new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body)), ip: '203.0.113.9', via: 'direct' as const });
    const obj = (b: any) => (b instanceof Uint8Array ? JSON.parse(new TextDecoder().decode(b)) : b);
    const cfg = async () => obj((await req('/config', '', {}, 'GET')).body);
    const c0 = await cfg();
    const credits = async (n: number) => {
      const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(b64urlDecode(c0.issuerKey))));
      const r = await req('/credits/free', { requests: pend.map((p) => b64url(p.request)) });
      const j = obj(r.body);
      return Promise.all(pend.map((p, i) => p.finalize(b64urlDecode(j.responses[i]))));
    };
    const env = { model: model.id, stream: true, encrypted_request: 'ab'.repeat(40) };
    const send = async (tok: string[]) => req('/v1/chat', env, { 'x-r0-model': model.id, 'x-r0-credits': tok.join(','), 'x-encryption-version': '4', 'x-signing-algo': 'ecdsa', 'x-client-pub-key': 'ab'.repeat(32), 'x-model-pub-key': 'cd'.repeat(32) });
    for (let i = 0; i < 3; i++) {
      const tok = await credits(model.credits);
      const r = await send(tok);
      expect(r.status).toBe(503);
      const j = obj(r.body);
      expect(j.code).toBe('provider_busy');
      expect(j.error).toBe(`${model.name} is busy at its provider right now, so it did not answer. Your credits were not used. Try again in a few minutes, or pick another model.`);
      expect(j.error).not.toMatch(/backoff/);
      expect((await send(tok)).status).toBe(503); // the same credits are good again (released)
    }
    const c1 = await cfg();
    expect(c1.models.find((m: any) => m.id === model.id).busy.fails).toBeGreaterThanOrEqual(3);
    expect(c1.defaultModel === undefined || c1.defaultModel !== model.id).toBe(true);
    status = 200;
    // a real answer (any status below 400) clears it
    await send(await credits(model.credits));
    expect((await cfg()).models.find((m: any) => m.id === model.id).busy).toBeUndefined();
  });
});
