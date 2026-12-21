// P6f: speech to text, sealed (EHBP) end to end; the gateway only forwards sealed frames and takes flat credits.
import { describe, it, expect, beforeAll } from 'vitest';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { MockEhbpUpstream, MOCK_B_AUDIO } from '../src/upstream/mockEhbp.ts';
import { MultiUpstream } from '../src/upstream/multi.ts';
import { TinfoilUpstream } from '../src/upstream/tinfoil.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { inProcessFetch } from './helpers.ts';
import { ohttpFetch, ohttpJson, collect } from '../../attest/src/client.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { b64url, b64urlDecode, hexToBytes, dec, enc, bytesToHex } from '../../attest/src/bytes.ts';
import { sealRequest } from '../../attest/src/ehbp.ts';
import { KEM_XWING } from '../../attest/src/hpke.ts';
import { verifyMockEhbpReport, MOCK_EHBP_HOST } from '../../attest/src/mock.ts';
import { multipart, safeName, isAudioFile } from '../../app/src/lib/transcribe.ts';

const logs: string[] = [];
let f: typeof fetch, cfg: any, o: any;
const getCredits = async (n: number) => {
  const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(b64urlDecode(cfg.issuerKey))));
  const j = await (await f('/api/credits/free', { method: 'POST', body: JSON.stringify({ requests: pend.map((p) => b64url(p.request)) }) })).json();
  return Promise.all(pend.map((p, i) => p.finalize(b64urlDecode(j.responses[i]))));
};
beforeAll(async () => {
  setLogSink((l) => logs.push(l));
  const upstream = new MultiUpstream([{ id: 'near-ai', name: 'NEAR AI', up: await MockUpstream.create(0) }, { id: 'tinfoil', name: 'Tinfoil', up: new MockEhbpUpstream(0) }]);
  const app = createApp({ upstream, issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 50, relayLimitPerMin: 1000, maxBody: 1_500_000 });
  f = inProcessFetch(app.handle);
  cfg = await (await f('/api/config')).json();
  o = { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f };
});

describe('P6f speech to text', () => {
  it('config lists audio models apart from chat models', () => {
    expect(cfg.audioModels.map((m: any) => m.id)).toEqual(MOCK_B_AUDIO.map((m) => m.id));
    expect(cfg.models.some((m: any) => m.id === MOCK_B_AUDIO[0].id)).toBe(false);
  });

  it('a sealed audio form is answered with a sealed transcript; the gateway never sees the audio', async () => {
    const m = MOCK_B_AUDIO[0];
    const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    const rep = await ohttpJson(o, 'GET', `/attest/report?model=${encodeURIComponent(m.id)}&nonce=${nonce}`);
    const v = verifyMockEhbpReport(rep.data, nonce, m.id);
    expect(v.identity?.e2eeKey).toBeTruthy();
    const SECRET = 'audio-bytes-that-must-stay-sealed';
    const form = multipart({ model: 'whisper-sim', response_format: 'json' }, { name: 'my voice memo.m4a', type: 'audio/mp4', bytes: enc.encode(SECRET) });
    const s = sealRequest(KEM_XWING, hexToBytes(v.identity!.e2eeKey!), form.body);
    const credits = await getCredits(m.credits);
    const res = await ohttpFetch(o, 'POST', '/v1/audio', [['x-r0-model', m.id], ['x-r0-credits', credits.join(',')], ['ehbp-encapsulated-key', s.encHex], ['x-r0-enclave-host', MOCK_EHBP_HOST], ['x-r0-content-type', form.contentType]], s.body);
    expect(res.status).toBe(200);
    const raw = await collect(res.body);
    expect(dec.decode(raw)).not.toContain(SECRET);
    const nonceHex = res.headers.find(([k]) => k === 'ehbp-response-nonce')![1];
    const j = JSON.parse(dec.decode(s.responseOpener(nonceHex).push(raw, true).reduce((a, b) => new Uint8Array([...a, ...b]), new Uint8Array())));
    expect(j.text).toMatch(/Demo transcript .* named my_voice_memo\.m4a/);
    expect(logs.join('\n')).not.toContain(SECRET);
  });

  it('refuses readable bodies, a wrong credit count and a bad content type before anything is forwarded', async () => {
    const m = MOCK_B_AUDIO[0];
    const form = multipart({ model: 'x' }, { name: 'a.mp3', type: 'audio/mpeg', bytes: new Uint8Array(10) });
    const post = async (headers: [string, string][], body: Uint8Array) => { const r = await ohttpFetch(o, 'POST', '/v1/audio', headers, body); return { status: r.status, text: dec.decode(await collect(r.body)) }; };
    const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    const v = verifyMockEhbpReport((await ohttpJson(o, 'GET', `/attest/report?model=${encodeURIComponent(m.id)}&nonce=${nonce}`)).data, nonce, m.id);
    const sealedLike = sealRequest(KEM_XWING, hexToBytes(v.identity!.e2eeKey!), form.body);
    const base: [string, string][] = [['x-r0-model', m.id], ['ehbp-encapsulated-key', sealedLike.encHex], ['x-r0-enclave-host', MOCK_EHBP_HOST], ['x-r0-content-type', form.contentType]];
    expect((await post([...base, ['x-r0-credits', (await getCredits(m.credits)).join(',')]], form.body)).text).toMatch(/end-to-end encrypted/);
    expect((await post([...base, ['x-r0-credits', (await getCredits(1)).join(',')]], sealedLike.body)).status).toBe(402);
    const badType: [string, string][] = base.map(([k, v]) => [k, k === 'x-r0-content-type' ? 'text/plain' : v]);
    expect((await post([...badType, ['x-r0-credits', (await getCredits(m.credits)).join(',')]], sealedLike.body)).text).toMatch(/content type/);
    expect((await post([['x-r0-model', 'nope'], ['x-r0-credits', '']], sealedLike.body)).status).toBe(404);
  });

  it('Tinfoil: forwards only to a Tinfoil host, with the multipart type, the model and the key', async () => {
    const calls: any[] = [];
    const fake = (async (url: string, init: any = {}) => { calls.push({ url, init }); return new Response(new Uint8Array([0, 0, 0, 0]), { headers: { 'ehbp-response-nonce': 'cd'.repeat(32), 'content-type': 'application/json' } }); }) as any;
    const t = new TinfoilUpstream('KEY', fake);
    (t as any).availableAudio = [{ id: 'tinfoil/whisper-large-v3-turbo' }];
    const ct = 'multipart/form-data; boundary=r0' + 'ab'.repeat(16);
    expect((await t.audio('tinfoil/whisper-large-v3-turbo', { 'x-r0-enclave-host': 'evil.example', 'x-r0-content-type': ct, 'ehbp-encapsulated-key': 'ab' }, new Uint8Array(8))).status).toBe(400);
    expect((await t.audio('tinfoil/whisper-large-v3-turbo', { 'x-r0-enclave-host': 'router-3.tinfoil.sh', 'x-r0-content-type': 'text/plain', 'ehbp-encapsulated-key': 'ab' }, new Uint8Array(8))).status).toBe(400);
    expect(calls).toEqual([]);
    const ok = await t.audio('tinfoil/whisper-large-v3-turbo', { 'x-r0-enclave-host': 'router-3.tinfoil.sh', 'x-r0-content-type': ct, 'ehbp-encapsulated-key': 'ab'.repeat(1120) }, new Uint8Array(8));
    expect(calls[0].url).toBe('https://router-3.tinfoil.sh/v1/audio/transcriptions');
    expect(calls[0].init.headers).toMatchObject({ 'content-type': ct, authorization: 'Bearer KEY', 'x-tinfoil-model': 'whisper-large-v3-turbo' });
    expect(ok.headers?.['ehbp-response-nonce']).toBe('cd'.repeat(32));
  });

  it('multipart and file names', () => {
    const { body, contentType } = multipart({ model: 'm' }, { name: 'x.wav', type: 'audio/wav', bytes: new Uint8Array([1, 2]) }, 'r0' + '00'.repeat(16));
    expect(contentType).toBe('multipart/form-data; boundary=r0' + '00'.repeat(16));
    expect(dec.decode(body)).toContain('name="file"; filename="x.wav"\r\nContent-Type: audio/wav\r\n\r\n');
    expect(safeName('a"; evil=1\r\n.mp3')).toBe('a_evil_1_.mp3');
    expect(safeName('noext')).toBe('noext.audio');
    expect(isAudioFile({ name: 'v.m4a', type: '' })).toBe(true);
    expect(isAudioFile({ name: 'v.pdf', type: 'application/pdf' })).toBe(false);
  });
});
