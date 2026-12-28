import { describe, it, expect } from 'vitest';
import { callerIp, v1Routes } from '../src/v1Api.ts';
import { createApp } from '../src/app.ts';

const models = () => [{ id: 'Qwen/Q', name: 'Q', provider: 'near-ai', credits: 1, context: 262144, maxOutput: 4096, checkedAt: '2026-12-21T12:00:00Z' }] as any;
const req = (method: string, path: string, o: any = {}) => ({ method, path, query: new URLSearchParams(), headers: {}, body: new Uint8Array(), ip: '198.51.100.7', via: 'direct' as const, ...o });

describe('api.r0.computer/v1 (X3)', () => {
  it('lists the models in the OpenAI shape', async () => {
    const res: any = await v1Routes({ models }, async () => { throw new Error(); })['GET /v1/models'](req('GET', '/v1/models'));
    expect(res.body).toEqual({ object: 'list', data: [{ id: 'Qwen/Q', object: 'model', created: 1797854400, owned_by: 'near-ai', r0: { name: 'Q', credits: 1, context: 262144, max_output: 4096, images: false, encryption: 'near-v4', checked_at: '2026-12-21T12:00:00Z' } }] });
  });
  it('a readable chat is refused, never passed on and not repeated in the answer; an encrypted one goes through the usual rules', async () => {
    let sent = 0, spent = 0;
    const app = createApp({ upstream: { models, mode: 'live', name: 'x', chat: async () => { sent++; } } as any, issuer: { publicKeyB64: '', redeem: async () => { spent++; return { ok: false, reason: 'no' }; } } as any, gatewayKey: {} as any, freeCreditsPerDay: 1, relayLimitPerMin: 5, maxBody: 1e6 } as any);
    const body = new TextEncoder().encode(JSON.stringify({ model: 'Qwen/Q', messages: [{ role: 'user', content: 'my secret' }] }));
    const res: any = await app.handle(req('POST', '/v1/chat/completions', { body }));
    expect(res.status).toBe(400); expect(res.body.error.code).toBe('encryption_required'); expect(JSON.stringify(res)).not.toContain('my secret');
    const named: any = await app.handle(req('POST', '/v1/chat/completions', { body, headers: { 'x-r0-model': 'Qwen/Q', 'x-r0-credits': 'a' } }));
    expect(named.status).toBe(400); expect(named.body.error).toMatch(/end-to-end encrypted/); expect([sent, spent]).toEqual([0, 0]);
    const sealed = new TextEncoder().encode(JSON.stringify({ model: 'Qwen/Q', encrypted_request: 'ab'.repeat(90) }));
    const paid: any = await app.handle(req('POST', '/v1/chat/completions', { body: sealed, headers: { 'x-r0-model': 'Qwen/Q', 'x-encryption-version': '4', 'x-r0-credits': 'a' } }));
    expect(paid.status).toBe(402); expect([sent, spent]).toEqual([0, 1]); // it got as far as the credits
  });
  it('an address the caller made up does not get round the limit', async () => {
    const h = (host: string, xff?: string) => ({ host, ...(xff ? { 'x-forwarded-for': xff } : {}) });
    expect(callerIp(h('app.r0.computer', '203.0.113.5'), '127.0.0.1', true)).toBe('203.0.113.5');
    expect(callerIp(h('api.r0.computer', '203.0.113.5'), '127.0.0.1', true, false)).toBe('api-host');
    expect(callerIp(h('API.r0.computer:443', '1.2.3.4'), '127.0.0.1', true, false)).toBe('api-host');
    expect(callerIp(h('api.r0.computer', '203.0.113.5'), '127.0.0.1', true, true)).toBe('203.0.113.5');
    expect(callerIp(h('api.r0.computer', '203.0.113.5'), '10.0.0.1', false)).toBe('10.0.0.1');
    const app = createApp({ upstream: { models, mode: 'live', name: 'x' } as any, issuer: { publicKeyB64: '' } as any, gatewayKey: {} as any, freeCreditsPerDay: 1, relayLimitPerMin: 5, gatewayLimitPerMin: 3, maxBody: 1e6 } as any);
    const codes = []; for (let i = 0; i < 5; i++) codes.push((await app.handle(req('GET', '/v1/models', { ip: 'api-host' }))).status);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
  });
  it('SA-apiedges: GET /v1/models/{model} answers from the listed models, raw slash or %2F; others get OpenAI-shaped errors', async () => {
    let list = models();
    const app = createApp({ upstream: { models: () => list, mode: 'live', name: 'x' } as any, issuer: { publicKeyB64: '' } as any, gatewayKey: {} as any, freeCreditsPerDay: 1, relayLimitPerMin: 5, maxBody: 1e6 } as any);
    const whole: any = await app.handle(req('GET', '/v1/models'));
    for (const p of ['/v1/models/Qwen/Q', '/v1/models/Qwen%2FQ']) {
      const one: any = await app.handle(req('GET', p));
      expect(one.status).toBe(200); expect(one.body).toEqual(whole.body.data[0]); expect(one.headers['access-control-allow-origin']).toBe('*');
    }
    const secret = 'Qwen/my-secret-%ZZ';
    for (const p of ['/v1/models/nope', '/v1/models/' + secret, '/v1/models/%E0%A4%A']) {
      const no: any = await app.handle(req('GET', p));
      expect(no.status).toBe(404); expect(no.body.error.code).toBe('model_not_found'); expect(JSON.stringify(no.body)).not.toContain('secret');
    }
    list = []; // stopped verifying: gone from retrieve too, without a deploy
    expect((await app.handle(req('GET', '/v1/models/Qwen/Q'))).status).toBe(404);
    const wrong: any = await app.handle(req('GET', '/v1/chat/completions'));
    expect(wrong.status).toBe(405); expect(wrong.headers.allow).toBe('POST'); expect(wrong.body.error.code).toBe('method_not_allowed');
    const post: any = await app.handle(req('POST', '/v1/models/Qwen/Q'));
    expect(post.status).toBe(405); expect(post.headers.allow).toBe('GET');
    const unknown: any = await app.handle(req('GET', '/v1/tinfoil/gpt-oss-120b'));
    expect(unknown.status).toBe(404); expect(unknown.body.error).toMatchObject({ type: 'invalid_request_error', code: 'not_found' }); expect(unknown.body.error.message).toMatch(/GET \/v1\/models\/\{model\}/);
    const base: any = await app.handle(req('GET', '/v1/')); // NIGHT-4af: the base URL shown on the API page
    expect(base.status).toBe(200); expect(base.body.routes).toContain('POST /v1/chat/completions'); expect(base.body.docs).toMatch(/build\.html$/); expect(base.headers['access-control-allow-origin']).toBe('*');
    expect((await app.handle(req('POST', '/v1/'))).status).toBe(404);
    const outside: any = await app.handle(req('GET', '/nowhere'));
    expect(outside.body).toEqual({ error: 'not found' }); // outside /v1/: unchanged
  });
});

