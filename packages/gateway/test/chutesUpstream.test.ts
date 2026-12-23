// P6c: the third provider end to end on a simulated provider: catalog filter, listing only after r0's own check,
// instance key + single-use tokens held by the gateway, device seals to the instance (ML-KEM-768), the simulated
// instance opens it and streams a sealed answer, the device opens it. r0 never sees the text.
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ml_kem768 } from '@r0computer/post-quantum/ml-kem.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { createApp, sealedChutesBody } from '../src/app.ts';
import { MultiUpstream } from '../src/upstream/multi.ts';
import { ChutesUpstream, chutesCandidate, chutesCredits, chutesListable, CHUTES_TOKEN, KEEP_LISTED_MS, KEEP_UNCHECKED_MS, RECHECK_AFTER_MS } from '../src/upstream/chutes.ts';
import { EvidenceDesk } from '../src/upstream/evidenceDesk.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { inProcessFetch } from './helpers.ts';
import { ohttpFetch, collect } from '../../attest/src/client.ts';
import { chutesChat } from '../../attest/src/chutesChat.ts';
import { openChutesRequest, deriveKey, LABEL } from '../../attest/src/chutesE2e.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { b64url, b64urlDecode, hexToBytes, enc } from '../../attest/src/bytes.ts';

const V = JSON.parse(readFileSync(new URL('../../attest/test/fixtures/chutes/chutes-e2e-v1-vectors.json', import.meta.url), 'utf8')).v1;
const SECRET = 'my passport number is X1234567';
const CH = 'f4b3e1af-1a2d-5791-b824-9e2432cb6d3e', INST = '11111111-2222-4333-8444-555555555555';
const b64d = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64e = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const catalog = { data: [
  { id: 'Qwen/Qwen4-35B-A3B-TEE', chute_id: CH, confidential_compute: true, hugging_face_id: 'Qwen/Qwen4-35B-A3B', pricing: { prompt: 0.036, completion: 0.22 }, context_length: 1048576, max_output_length: 65536, input_modalities: ['text', 'image'] },
  { id: 'dealignai/GLM-5.3-Flash-UNCENSORED-TEE', chute_id: CH, confidential_compute: true, hugging_face_id: 'x/y', pricing: {} },
  { id: 'coder3101/gemma-4-31B-it-heretic-TEE', chute_id: CH, confidential_compute: true, hugging_face_id: 'x/y', pricing: {} },
  { id: 'google/gemini-3-flash-TEE', chute_id: CH, confidential_compute: true, hugging_face_id: 'x/y', pricing: {} },
  { id: 'Amazon-FMR/Ergo-TEE', chute_id: CH, confidential_compute: true, pricing: {} },
  { id: 'zai-org/GLM-5.3', chute_id: CH, confidential_compute: false, pricing: {} },
] };

function provider() {
  const seen: { url: string; headers: Record<string, string>; body?: Uint8Array }[] = [];
  let tokens = 0;
  const f = (async (u: any, init?: any) => {
    const url = String(u), headers = Object.fromEntries(Object.entries(init?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    seen.push({ url, headers, body: init?.body });
    if (url.endsWith('/v1/models')) return new Response(JSON.stringify(catalog));
    if (url.endsWith('/image_digests')) return new Response('{"items":[]}');
    if (url.includes('/e2e/instances/')) {
      if (headers.authorization !== 'Bearer cpk_test') return new Response('{}', { status: 401 });
      return new Response(JSON.stringify({ instances: [{ instance_id: INST, e2e_pubkey: V.instance_pk, config_id: 'cfg', version: 'v', nonces: Array.from({ length: 3 }, () => 'tok' + (tokens++) + 'abcdefgh') }], nonce_expires_in: 60 }));
    }
    // P6d: like the real provider, the evidence route refuses a Bearer key (401) and takes X-API-Key or nothing.
    if (url.includes('/evidence')) {
      if (headers.authorization) return new Response('{"detail":"Invalid token or user not found"}', { status: 401 });
      if (headers['x-api-key'] !== undefined && headers['x-api-key'] !== 'cpk_test') return new Response('{}', { status: 401 });
      return new Response(JSON.stringify({ evidence: [{ instance_id: INST, quote: 'AA==', workload: null }] }));
    }
    if (url.endsWith('/e2e/invoke')) {
      // The simulated instance: opens the request with its key, answers sealed to the device's response key.
      const req = await openChutesRequest(new Uint8Array(init.body), hexToBytes(V.instance_sk));
      const { cipherText, sharedSecret } = ml_kem768.encapsulate(b64d(req.e2e_response_pk));
      const key = deriveKey(sharedSecret, cipherText, LABEL.stream);
      let n = 0;
      const seal = (t: string) => { const nonce = new Uint8Array(12); nonce[0] = ++n; return `data: {"e2e":"${b64e(new Uint8Array([...nonce, ...chacha20poly1305(key, nonce).encrypt(enc.encode(t))]))}"}\n\n`; };
      const said = req.messages[0].content === SECRET ? 'I read your message.' : 'other';
      const out = `data: {"e2e_init":"${b64e(cipherText)}"}\n\n` + seal(`data: {"choices":[{"index":0,"delta":{"content":"${said.slice(0, 6)}"},"finish_reason":null}]}\n\n`)
        + seal(`data: {"choices":[{"index":0,"delta":{"content":"${said.slice(6)}"},"finish_reason":"stop"}],"usage":{"total_tokens":9}}\n\n`) + seal('data: [DONE]\n\n') + 'data: {"usage":{"total_tokens":999}}\n\n';
      return new Response(out, { headers: { 'content-type': 'text/event-stream' } });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { f, seen };
}

const pass = (state = 'degraded') => ({ state, checks: [{ id: 'fresh', status: 'pass' }, { id: 'binding', status: 'pass' }, { id: 'gpu', status: 'pass' }, { id: 'workload', status: 'warn' }] }) as any;

describe('Chutes provider with r0 key (P6c)', () => {
  const logs: string[] = [];
  let s: any;
  beforeAll(async () => {
    setLogSink((l) => logs.push(l));
    const p = provider();
    const up = new ChutesUpstream('cpk_test', async () => pass(), p.f, Date.now, new EvidenceDesk({ windowMs: 0, gatherMs: 0 }));
    await up.refresh();
    const app = createApp({ upstream: new MultiUpstream([{ id: 'chutes', name: 'Chutes', up }]), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 100, maxBody: 1_500_000 });
    const f = inProcessFetch(app.handle);
    const cfg = await (await f('/api/config')).json();
    const o = { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f };
    const getCredits = async (n: number) => {
      const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(b64urlDecode(cfg.issuerKey))));
      const j = await (await f('/api/credits/free', { method: 'POST', body: JSON.stringify({ requests: pend.map((x) => b64url(x.request)) }) })).json();
      return Promise.all(pend.map((x, i) => x.finalize(b64urlDecode(j.responses[i]))));
    };
    s = { p, up, f, cfg, o, getCredits };
  });

  it('lists only open TEE models with intact safety training, after r0 checked them', () => {
    expect(s.up.models().map((m: any) => m.id)).toEqual(['chutes/Qwen/Qwen4-35B-A3B-TEE']);
    const m = s.cfg.models.find((x: any) => x.id === 'chutes/Qwen/Qwen4-35B-A3B-TEE');
    expect(m).toMatchObject({ provider: 'chutes', e2ee: 'chutes-v1', images: true, family: 'Qwen', credits: 1 });
    expect(chutesCandidate(catalog.data[1])).toMatch(/safety/);
    expect(chutesCandidate(catalog.data[2])).toMatch(/safety/);
    // U-chutesgemma: open Gemma weights are checked like any other model; a Gemini id stays refused.
    expect(chutesCandidate(catalog.data[3])).toMatch(/closed/);
    expect(chutesCandidate({ id: 'google/gemma-4-26B-A4B-it-TEE', chute_id: CH, confidential_compute: true, hugging_face_id: 'google/gemma-4-26B-A4B-it' })).toBeUndefined();
    expect(chutesCandidate({ id: 'google/gemma-4-26B-A4B-it-TEE', chute_id: CH, confidential_compute: false, hugging_face_id: 'google/gemma-4-26B-A4B-it' })).toMatch(/TEE/);
    expect(chutesCandidate(catalog.data[4])).toMatch(/weights/);
    expect(chutesCandidate(catalog.data[5])).toMatch(/TEE/);
    expect(chutesCredits({ pricing: { prompt: 1.85, completion: 9.5 } })).toBe(14);
  });
  it('an unpinned VM image is recorded for the operator (U-chutespinwatch)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'r0-pin-'));
    const detail = 'MRTD 261ce538b435e2d0…, RTMR3 828ffb9290d18db8… match none of the 91 values r0 pinned on 2026-12-23';
    const up = new ChutesUpstream('cpk_test', async () => ({ state: 'failed', checks: [{ id: 'intel', status: 'pass' }, { id: 'compose', status: 'fail', detail }] }) as any, provider().f, Date.now, new EvidenceDesk({ windowMs: 0, gatherMs: 0 }), join(dir, 'chutes.json'));
    await up.refresh();
    expect(up.models()).toEqual([]);
    const saved = JSON.parse(readFileSync(join(dir, 'chutes.json.unknown-images.json'), 'utf8'));
    expect(saved).toEqual([expect.objectContaining({ mrtd: '261ce538b435e2d0', rtmr3: '828ffb9290d18db8', models: ['chutes/Qwen/Qwen4-35B-A3B-TEE'] })]);
    rmSync(dir, { recursive: true });
  });
  it('a model whose check does not pass is not listed', async () => {
    const up = new ChutesUpstream('cpk_test', async () => ({ state: 'failed', checks: [{ id: 'binding', status: 'fail' }] }) as any, provider().f);
    await up.refresh();
    expect(up.models()).toEqual([]);
    expect(chutesListable({ checks: [{ id: 'fresh', status: 'pass' }, { id: 'binding', status: 'skip' }, { id: 'gpu', status: 'pass' }] } as any)).toBe(false);
  });
  it('the report carries the instance key for the device; the API key never leaves the gateway', async () => {
    const r = await s.f('/api/attest/report?model=' + encodeURIComponent('chutes/Qwen/Qwen4-35B-A3B-TEE') + '&nonce=' + 'ab'.repeat(32));
    const j = await r.json();
    expect(j.instance).toEqual({ instance_id: INST, e2e_pubkey: V.instance_pk, config_id: 'cfg' });
    expect(JSON.stringify(j)).not.toMatch(/cpk_test|tok\d/);
  });
  it('device seals to the instance, the gateway adds key + single-use token, the device opens the sealed answer', async () => {
    let text = '', fin: any;
    for await (const ev of chutesChat(s.o, { model: 'chutes/Qwen/Qwen4-35B-A3B-TEE', instanceId: INST, e2eeKey: V.instance_pk, messages: [{ role: 'user', content: SECRET }], credits: () => s.getCredits(1) })) {
      if (ev.delta) text += ev.delta; if (ev.finish) fin = ev.finish;
    }
    expect(text).toBe('I read your message.');
    expect(fin.usage.total_tokens).toBe(9); // sealed usage, not the relay's plain line
    const inv = s.p.seen.filter((x: any) => x.url.endsWith('/e2e/invoke'));
    expect(inv.at(-1).headers).toMatchObject({ authorization: 'Bearer cpk_test', 'x-chute-id': CH, 'x-instance-id': INST, 'x-e2e-stream': 'true', 'x-e2e-path': '/v1/chat/completions' });
    expect(inv.at(-1).headers['x-e2e-nonce']).toMatch(/^tok\d+abcdefgh$/);
    // r0 never had the text: not in what it forwarded, not in its logs
    expect(new TextDecoder().decode(inv.at(-1).body)).not.toContain('passport');
    expect(logs.join('\n')).not.toContain('passport');
    // each token is used once
    const used = inv.map((x: any) => x.headers['x-e2e-nonce']);
    expect(new Set(used).size).toBe(used.length);
  });
  it('the gateway refuses anything readable and an unknown instance', async () => {
    const plain = enc.encode(JSON.stringify({ model: 'x', messages: [{ role: 'user', content: SECRET.repeat(60) }] }));
    expect(sealedChutesBody(plain)).toBe(false);
    expect(sealedChutesBody(enc.encode('x'.repeat(5000)))).toBe(false);
    const r = await ohttpFetch(s.o, 'POST', '/v1/chat', [['x-r0-model', 'chutes/Qwen/Qwen4-35B-A3B-TEE'], ['x-r0-credits', (await s.getCredits(1)).join(',')], ['x-r0-chutes-instance', INST]], plain);
    expect(r.status).toBe(400);
    const gone = '99999999-2222-4333-8444-555555555555';
    await expect((async () => { for await (const _ of chutesChat(s.o, { model: 'chutes/Qwen/Qwen4-35B-A3B-TEE', instanceId: gone, e2eeKey: V.instance_pk, messages: [{ role: 'user', content: 'hi' }], credits: () => s.getCredits(1) })) { /* */ } })()).rejects.toMatchObject({ status: 410, code: 'chutes-instance-gone' });
    await collect((await ohttpFetch(s.o, 'GET', '/config')).body);
  });
});

// P6d: the real provider hands out 5 of a model's instances per list call (in a changing order), each with tokens
// valid 60 s, while the evidence route lists every instance and can take most of a minute (rate limit queue).
describe('Chutes instance choice against a rotating instance list', () => {
  const pool = Array.from({ length: 15 }, (_, i) => `11111111-2222-4333-8444-${String(i).padStart(12, '0')}`);
  function rotating(clock: { t: number }) {
    let call = 0, tok = 0;
    const issued = new Map<string, { inst: string; exp: number }>();
    const used: string[] = [];
    const f = (async (u: any, init?: any) => {
      const url = String(u), h = Object.fromEntries(Object.entries(init?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
      if (url.endsWith('/v1/models')) return new Response(JSON.stringify(catalog));
      if (url.endsWith('/image_digests')) return new Response('{"items":[]}');
      if (url.includes('/evidence')) { clock.t += 50_000; return new Response(JSON.stringify({ evidence: pool.map((id) => ({ instance_id: id, quote: 'AA==' })) })); }
      if (url.includes('/e2e/instances/')) {
        const start = (call++ * 5) % pool.length;
        const five = [0, 1, 2, 3, 4].map((k) => pool[(start + k) % pool.length]);
        return new Response(JSON.stringify({ nonce_expires_in: 60, instances: five.map((id) => ({ instance_id: id, e2e_pubkey: V.instance_pk, nonces: [0, 1].map(() => { const n = (tok++) + '.tok-abcdefgh'; issued.set(n, { inst: id, exp: clock.t + 60_000 }); return n; }) })) }));
      }
      if (url.endsWith('/e2e/invoke')) {
        const n = issued.get(h['x-e2e-nonce']);
        if (!n || n.inst !== h['x-instance-id'] || n.exp < clock.t || used.includes(h['x-e2e-nonce'])) return new Response('{"detail":"bad nonce"}', { status: 403 });
        used.push(h['x-e2e-nonce']);
        return new Response('data: ok\n\n', { headers: { 'content-type': 'text/event-stream' } });
      }
      return new Response('nf', { status: 404 });
    }) as typeof fetch;
    return { f, used };
  }
  const listable = async () => ({ state: 'degraded', checks: ['fresh', 'binding', 'gpu'].map((id) => ({ id, status: 'pass' })) }) as any;

  it('the reported instance comes with fresh tokens after a slow evidence fetch, and a send 50 s later goes through', async () => {
    const clock = { t: 1_000_000 };
    const r = rotating(clock);
    const up = new ChutesUpstream('cpk_test', listable, r.f, () => clock.t, new EvidenceDesk({ windowMs: 0, gatherMs: 0 }));
    await up.refresh();
    const m = up.models()[0].id;
    for (let k = 0; k < 3; k++) {
      const rep = await up.report(m, 'ab'.repeat(32));
      expect(rep.status).toBe(200);
      const inst = JSON.parse(new TextDecoder().decode(rep.body)).instance.instance_id;
      clock.t += 50_000; // the device checks the evidence, the user types
      const res = await up.chat(m, { 'x-r0-chutes-instance': inst }, new Uint8Array([1]));
      expect(res.status, `round ${k}`).toBe(200);
    }
  });

  it('after the held tokens expired, fresh lists are searched for that same instance', async () => {
    const clock = { t: 1_000_000 };
    const r = rotating(clock);
    const up = new ChutesUpstream('cpk_test', listable, r.f, () => clock.t, new EvidenceDesk({ windowMs: 0, gatherMs: 0 }));
    await up.refresh();
    const m = up.models()[0].id;
    const inst = JSON.parse(new TextDecoder().decode((await up.report(m, 'cd'.repeat(32))).body)).instance.instance_id;
    clock.t += 5 * 60_000;
    expect((await up.chat(m, { 'x-r0-chutes-instance': inst }, new Uint8Array([1]))).status).toBe(200);
    expect(r.used).toHaveLength(1);
  });
});

describe('U-restart: the list survives a restart', () => {
  const good = async () => ({ state: 'degraded', checks: ['fresh', 'binding', 'gpu'].map((id) => ({ id, status: 'pass' })) }) as any;
  const make = (file: string, clock: { t: number }, verify: any = good) => new ChutesUpstream('cpk_test', verify, provider().f, () => clock.t, new EvidenceDesk({ windowMs: 0, gatherMs: 0 }), file);

  it('lists recently checked models at once and serves their reports; the next round drops one that now fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'r0-chutes-')), file = join(dir, 'list.json'), clock = { t: Date.parse('2026-12-21T00:00:00Z') };
    const a = make(file, clock);
    await a.refresh();
    const ids = a.models().map((m) => m.id);
    expect(ids).toEqual(['chutes/Qwen/Qwen4-35B-A3B-TEE']);
    expect(readFileSync(file, 'utf8')).not.toMatch(/cpk_|nonces|tok\d/); // names and times only, no key and no tokens

    // right after a restart a fresh entry is not checked again (the provider's reports are for the devices then)
    clock.t += 10 * 60_000;
    let checks = 0;
    const soon = make(file, clock, async () => { checks++; return good(); });
    await soon.refresh();
    expect(checks).toBe(0);
    expect(soon.models()[0].checkedAt).toBe('2026-12-21T00:00:00.000Z');

    clock.t += RECHECK_AFTER_MS;
    const b = make(file, clock, async () => ({ state: 'failed', checks: [{ id: 'intel', status: 'fail' }] }));
    expect(b.models().map((m) => m.id)).toEqual(ids);
    expect(b.models()[0].checkedAt).toBe('2026-12-21T00:00:00.000Z'); // the time of the real check, not of the restart
    expect((await b.report(ids[0], 'ab'.repeat(32))).status).toBe(200);
    await b.refresh();
    expect(b.models()).toEqual([]);
    expect(make(file, clock).models()).toEqual([]);
    rmSync(dir, { recursive: true });
  });
  it('ignores old, future and damaged entries', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'r0-chutes-')), file = join(dir, 'list.json'), clock = { t: Date.parse('2026-12-21T00:00:00Z') };
    await make(file, clock).refresh();
    expect(make(file, { t: clock.t + KEEP_LISTED_MS }).models()).toEqual([]);
    expect(make(file, { t: clock.t - 1 }).models()).toEqual([]);
    for (const bad of ['', '{}', 'null', '[null,{}]', '[{"info":{"id":"x","checkedAt":"2026-12-21T00:00:00Z"},"chute":"../x"}]']) { writeFileSync(file, bad); expect(make(file, clock).models(), bad).toEqual([]); }
    rmSync(dir, { recursive: true });
  });
});

describe('U-delist: a catalog that cannot be read is not a verdict', () => {
  for (const [name, bad] of [['503', () => new Response('busy', { status: 503 })], ['a page that is not JSON', () => new Response('<html>')], ['no list', () => new Response('{}')], ['an empty list', () => new Response('{"data":[]}')], ['no connection', () => { throw new Error('down'); }]] as [string, () => Response][])
    it(`${name}: the models stay, but not longer than KEEP_UNCHECKED_MS after their last passed check`, async () => {
      const p = provider(), clock = { t: Date.parse('2026-12-21T00:00:00Z') };
      let down = false;
      const f = (async (u: any, i?: any) => (down && String(u).endsWith('/v1/models') ? bad() : p.f(u, i))) as typeof fetch;
      const up = new ChutesUpstream('cpk_test', async () => ({ state: 'degraded', checks: ['fresh', 'binding', 'gpu'].map((id) => ({ id, status: 'pass' })) }) as any, f, () => clock.t, new EvidenceDesk({ windowMs: 0, gatherMs: 0 }));
      await up.refresh();
      expect(up.models()).toHaveLength(1);
      down = true; clock.t += 3600_000;
      await up.refresh();
      expect(up.models()).toHaveLength(1);
      clock.t += KEEP_UNCHECKED_MS;
      await up.refresh();
      expect(up.models()).toEqual([]);
      down = false;
      await up.refresh();
      expect(up.models()).toHaveLength(1);
    });
});

describe('Chutes token format', () => {
  it('keeps the provider tokens with a dot and drops anything not header-safe', () => {
    expect(CHUTES_TOKEN.test('1734737000.Ab-cd_ef01234567890123456789012')).toBe(true);
    for (const bad of ['short', 'a b c d e f g h', 'abc\r\ndefgh', 'x'.repeat(129), 'abcdefgh:ij']) expect(CHUTES_TOKEN.test(bad)).toBe(false);
  });
});

describe('evidence that cannot be fetched is not a verdict (self-audit 2026-12-22)', () => {
  for (const [name, bad] of [['503', () => new Response('{"detail":"no instances"}', { status: 503 })], ['no connection', () => { throw new Error('down'); }]] as [string, () => Response][])
    it(`${name} twice in a round: the listed model stays, bounded by KEEP_UNCHECKED_MS; a failed check still drops it`, async () => {
      const p = provider(), clock = { t: Date.parse('2026-12-21T00:00:00Z') };
      let down = false, good = true;
      const f = (async (u: any, i?: any) => (down && String(u).includes('/evidence') ? bad() : p.f(u, i))) as typeof fetch;
      const up = new ChutesUpstream('cpk_test', async () => (good ? pass() : { state: 'failed', checks: [{ id: 'fresh', status: 'fail' }] }) as any, f, () => clock.t, new EvidenceDesk({ windowMs: 0, gatherMs: 0 }));
      await up.refresh();
      expect(up.models()).toHaveLength(1);
      down = true; clock.t += 3600_000;
      await up.refresh();
      expect(up.models()).toHaveLength(1);
      clock.t += KEEP_UNCHECKED_MS;
      await up.refresh();
      expect(up.models()).toEqual([]);
      down = false; await up.refresh();
      expect(up.models()).toHaveLength(1);
      good = false; clock.t += 3600_000; await up.refresh();
      expect(up.models()).toEqual([]);
    }, 30_000);
});
