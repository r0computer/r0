// P6h: read aloud. Text parts are sealed (EHBP) to the checked router; the WAV comes back sealed; flat credits per part.
import { describe, it, expect, beforeAll } from 'vitest';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { MockEhbpUpstream, MOCK_B_AUDIO } from '../src/upstream/mockEhbp.ts';
import { MultiUpstream } from '../src/upstream/multi.ts';
import { TinfoilUpstream, TINFOIL_AUDIO_CANDIDATES } from '../src/upstream/tinfoil.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { inProcessFetch } from './helpers.ts';
import { ohttpFetch, ohttpJson, collect } from '../../attest/src/client.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { b64url, b64urlDecode, hexToBytes, enc, dec, bytesToHex } from '../../attest/src/bytes.ts';
import { sealRequest } from '../../attest/src/ehbp.ts';
import { KEM_XWING } from '../../attest/src/hpke.ts';
import { verifyMockEhbpReport, MOCK_EHBP_HOST } from '../../attest/src/mock.ts';
import { speechText, splitForSpeech, speechPlan, isWav, MAX_PARTS } from '../../app/src/lib/speak.ts';

const logs: string[] = [];
let f: typeof fetch, cfg: any, o: any;
const getCredits = async (n: number) => {
  const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(b64urlDecode(cfg.issuerKey))));
  const j = await (await f('/api/credits/free', { method: 'POST', body: JSON.stringify({ requests: pend.map((p) => b64url(p.request)) }) })).json();
  return Promise.all(pend.map((p, i) => p.finalize(b64urlDecode(j.responses[i]))));
};
const TTS = MOCK_B_AUDIO.find((m) => m.task === 'speak')!;
beforeAll(async () => {
  setLogSink((l) => logs.push(l));
  const upstream = new MultiUpstream([{ id: 'near-ai', name: 'NEAR AI', up: await MockUpstream.create(0) }, { id: 'tinfoil', name: 'Tinfoil', up: new MockEhbpUpstream(0) }]);
  const app = createApp({ upstream, issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 50, relayLimitPerMin: 1000, maxBody: 1_500_000 });
  f = inProcessFetch(app.handle);
  cfg = await (await f('/api/config')).json();
  o = { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f };
});
async function seal(body: object) {
  const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  const rep = await ohttpJson(o, 'GET', `/attest/report?model=${encodeURIComponent(TTS.id)}&nonce=${nonce}`);
  const v = verifyMockEhbpReport(rep.data, nonce, TTS.id);
  return sealRequest(KEM_XWING, hexToBytes(v.identity!.e2eeKey!), enc.encode(JSON.stringify(body)));
}

describe('P6h read aloud', () => {
  it('a sealed text part comes back as sealed WAV; r0 never sees the text', async () => {
    const SECRET = 'the answer that must stay sealed.';
    const s = await seal({ model: 'tts-sim', input: SECRET, voice: 'demo_voice', response_format: 'wav' });
    const credits = await getCredits(TTS.credits);
    const res = await ohttpFetch(o, 'POST', '/v1/audio', [['x-r0-model', TTS.id], ['x-r0-credits', credits.join(',')], ['ehbp-encapsulated-key', s.encHex], ['x-r0-enclave-host', MOCK_EHBP_HOST], ['x-r0-content-type', 'application/json']], s.body);
    expect(res.status).toBe(200);
    const raw = await collect(res.body);
    expect(dec.decode(raw.subarray(0, 4))).not.toBe('RIFF');
    const nonce = res.headers.find(([k]) => k === 'ehbp-response-nonce')![1];
    const wav = s.responseOpener(nonce).push(raw, true).reduce((a, b) => new Uint8Array([...a, ...b]), new Uint8Array());
    expect(isWav(wav)).toBe(true);
    expect(logs.join('\n')).not.toContain(SECRET);
  });

  it('refuses a multipart type for speech and JSON for transcription; credits come back on errors', async () => {
    const s = await seal({ model: 'tts-sim', input: 'hi', voice: 'demo_voice' });
    const bad = await ohttpFetch(o, 'POST', '/v1/audio', [['x-r0-model', TTS.id], ['x-r0-credits', 'a'], ['ehbp-encapsulated-key', s.encHex], ['x-r0-enclave-host', MOCK_EHBP_HOST], ['x-r0-content-type', 'multipart/form-data; boundary=r0aaaaaaaaaaaaaaaaaa']], s.body);
    expect(bad.status).toBe(400);
    const stt = MOCK_B_AUDIO.find((m) => m.task === 'transcribe')!;
    const bad2 = await ohttpFetch(o, 'POST', '/v1/audio', [['x-r0-model', stt.id], ['x-r0-credits', 'a,b'], ['ehbp-encapsulated-key', s.encHex], ['x-r0-enclave-host', MOCK_EHBP_HOST], ['x-r0-content-type', 'application/json']], s.body);
    expect(bad2.status).toBe(400);
    const out = await seal({ model: 'tts-sim', input: '#outage', voice: 'demo_voice' });
    const credits = await getCredits(TTS.credits);
    const r = await ohttpFetch(o, 'POST', '/v1/audio', [['x-r0-model', TTS.id], ['x-r0-credits', credits.join(',')], ['ehbp-encapsulated-key', out.encHex], ['x-r0-enclave-host', MOCK_EHBP_HOST], ['x-r0-content-type', 'application/json']], out.body);
    expect(r.status).toBe(503);
    const again = await seal({ model: 'tts-sim', input: 'fine', voice: 'demo_voice' });
    const r2 = await ohttpFetch(o, 'POST', '/v1/audio', [['x-r0-model', TTS.id], ['x-r0-credits', credits.join(',')], ['ehbp-encapsulated-key', again.encHex], ['x-r0-enclave-host', MOCK_EHBP_HOST], ['x-r0-content-type', 'application/json']], again.body);
    expect(r2.status).toBe(200);
  });

  it('Tinfoil: speech goes to /v1/audio/speech as JSON', async () => {
    const calls: any[] = [];
    const t = new TinfoilUpstream('KEY', (async (url: string, init: any) => { calls.push({ url, init }); return new Response(new Uint8Array(10), { headers: { 'ehbp-response-nonce': 'ab'.repeat(32) } }); }) as any);
    (t as any).availableAudio = TINFOIL_AUDIO_CANDIDATES;
    const tts = TINFOIL_AUDIO_CANDIDATES.find((m) => m.task === 'speak')!;
    expect(tts).toMatchObject({ id: 'tinfoil/voxtral-tts', credits: 2, maxChars: 600 });
    expect((await t.audio(tts.id, { 'x-r0-enclave-host': 'router-3.tinfoil.sh', 'x-r0-content-type': 'multipart/form-data; boundary=r0aaaaaaaaaaaaaaaaaa', 'ehbp-encapsulated-key': 'ab' }, new Uint8Array(8))).status).toBe(400);
    const r = await t.audio(tts.id, { 'x-r0-enclave-host': 'router-3.tinfoil.sh', 'x-r0-content-type': 'application/json', 'ehbp-encapsulated-key': 'ab' }, new Uint8Array(8));
    expect(r.status).toBe(200);
    expect(calls[0].url).toBe('https://router-3.tinfoil.sh/v1/audio/speech');
    expect(calls[0].init.headers).toMatchObject({ 'content-type': 'application/json', 'x-tinfoil-model': 'voxtral-tts' });
  });

  it('turns markdown into speech text and splits it into parts', () => {
    expect(speechText('# Title\n\nSee [the docs](https://x.y) and `npm i`.\n\n```js\nlet a=1\n```\n- **bold** item\n| a | b |\n|---|---|\n| 1 | 2 |'))
      .toBe('Title\nSee the docs and npm i.\n(code left out)\nbold item\na, b\n1, 2');
    // U-markdown: the same parser as on screen
    expect(speechText('1. Run\n   ```sh\n   ls\n   ```\n2. See [Foo](https://a.b/Foo_(bar)) or https://a.b/c.\n- [x] ***done***, H<sub>2</sub>O &amp; 2*3*4')).toBe('Run\n(code left out)\nSee Foo or a link.\ndone, H2O & 2*3*4');
    const long = Array.from({ length: 50 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
    const parts = splitForSpeech(long, 120);
    const t0 = performance.now();
    for (const s of ['.', '!', '? ']) splitForSpeech(s.repeat(20000) + 'x', 120);
    expect(performance.now() - t0).toBeLessThan(500); // U-ticks
    expect(splitForSpeech('Really?! Yes... Go.', 12)).toEqual(['Really?!', 'Yes... Go.']);
    expect(parts.every((p) => p.length <= 120)).toBe(true);
    expect(parts.join(' ').replace(/\s+/g, ' ')).toBe(long);
    expect(parts.every((p) => p.endsWith('.'))).toBe(true);
    expect(splitForSpeech('Use version 3.5 now. Then .NET 8.0!', 21)).toEqual(['Use version 3.5 now.', 'Then .NET 8.0!']); // a part never ends inside a number
    const word = 'x'.repeat(300);
    expect(splitForSpeech(word, 100).every((p) => p.length <= 100)).toBe(true);
    const plan = speechPlan('Hello there. '.repeat(2000), TTS as any);
    expect(plan.parts.length).toBe(MAX_PARTS);
    expect(plan.cut).toBe(true);
    expect(plan.credits).toBe(MAX_PARTS * TTS.credits);
  });
});
