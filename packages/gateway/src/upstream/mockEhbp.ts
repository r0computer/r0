// DEMO MODE: a simulated second provider that speaks EHBP like the real one (sealed request and response bodies,
// hybrid post-quantum key). It runs inside the r0 gateway, so like the first demo enclave it is NOT private.
// Its model shares weights with the first demo model, so the app's failover can be exercised end to end.
import { xwing, KEM_XWING } from '../../../attest/src/hpke.ts';
import { openRequest, responseSealer } from '../../../attest/src/ehbp.ts';
import { makeMockEhbpReport, MOCK_EHBP_HOST } from '../../../attest/src/mock.ts';
import { enc, dec, randomBytes, bytesToHex } from '../../../attest/src/bytes.ts';
import { demoAnswer, templateError, MOCK_MODELS } from './mock.ts';
import type { Upstream, ModelInfo, AudioModelInfo, UpstreamReply } from './types.ts';

export const MOCK_B_PROVIDER = 'r0-demo-b';
export const MOCK_B_MODELS: ModelInfo[] = [
  { id: 'demo-b/llama-sim', name: 'Demo model (simulated, provider B)', provider: MOCK_B_PROVIDER, credits: 1, context: 32768, maxOutput: 1024, note: 'canned answers', weights: MOCK_MODELS[0].weights, e2ee: 'ehbp', webSearch: 3, quick: 'low' },
];

/** P6f: simulated speech to text (canned transcript naming what arrived; never a real transcription). */
export const MOCK_B_AUDIO: AudioModelInfo[] = [
  { id: 'demo-b/whisper-sim', name: 'Speech to text (simulated)', provider: MOCK_B_PROVIDER, credits: 2, task: 'transcribe', maxBytes: 1_400_000, e2ee: 'ehbp' },
  { id: 'demo-b/tts-sim', name: 'Text to speech (simulated)', provider: MOCK_B_PROVIDER, credits: 1, task: 'speak', maxBytes: 8_000, maxChars: 600, voices: ['demo_voice', 'demo_voice_2'], e2ee: 'ehbp' },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errStream = (msg: string) => (async function* () { yield enc.encode(JSON.stringify({ error: { message: msg } })); })();

/** A 16 kHz mono 16-bit WAV tone of the given length (demo text to speech). */
export function demoWav(seconds: number): Uint8Array {
  const sr = 16000, n = Math.round(sr * seconds), b = new Uint8Array(44 + n * 2), v = new DataView(b.buffer);
  const str = (o: number, t: string) => { for (let i = 0; i < t.length; i++) b[o + i] = t.charCodeAt(i); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(3000 * Math.sin(2 * Math.PI * 440 * i / sr)), true);
  return b;
}

export class MockEhbpUpstream implements Upstream {
  name = MOCK_B_PROVIDER;
  mode = 'demo' as const;
  private key = xwing.keypair(randomBytes(32));
  private root = randomBytes(32);
  constructor(private delayMs = 25) {}
  models() { return MOCK_B_MODELS; }
  audioModels() { return MOCK_B_AUDIO; }
  async audio(model: string, headers: Record<string, string>, body: Uint8Array): Promise<UpstreamReply> {
    const err = (status: number, error: string): UpstreamReply => ({ status, contentType: 'application/json', body: enc.encode(JSON.stringify({ error })) });
    const am = MOCK_B_AUDIO.find((m) => m.id === model);
    if (!am) return err(404, 'unknown model');
    if (headers['x-r0-enclave-host'] !== MOCK_EHBP_HOST) return err(400, 'unknown enclave host');
    let req;
    try { req = openRequest(KEM_XWING, this.key.sk, headers['ehbp-encapsulated-key'] ?? '', body); } catch { return err(400, 'could not decrypt request'); }
    if (am.task === 'speak') {
      // P6h demo: a short tone per part (longer text, longer tone); nothing is spoken.
      let j: any; try { j = JSON.parse(dec.decode(req.plaintext)); } catch { return err(400, 'bad request'); }
      if (typeof j?.input !== 'string' || !j.input.trim() || j.input.length > (am.maxChars ?? 600)) return err(400, 'input must be 1 to 600 characters');
      if (!am.voices?.includes(j.voice)) return err(400, 'unknown voice');
      if (j.input.includes('#outage')) return err(503, 'simulated outage');
      const sealer = responseSealer(req);
      return { status: 200, contentType: 'audio/wav', body: sealer.seal(demoWav(Math.min(2, 0.2 + j.input.length / 300))), headers: { 'ehbp-response-nonce': sealer.nonceHex } };
    }
    const boundary = /boundary=(.+)$/.exec(headers['x-r0-content-type'] ?? '')?.[1];
    const text = dec.decode(req.plaintext);
    const file = boundary ? text.split('--' + boundary).find((p) => /name="file"/.test(p)) : undefined;
    const fname = /filename="([^"]*)"/.exec(file ?? '')?.[1] ?? '?';
    const bytes = file ? enc.encode(file.slice(file.indexOf('\r\n\r\n') + 4)).length - 2 : 0;
    const sealer = responseSealer(req);
    const out = { text: `Demo transcript (simulated, nothing was listened to): received ${bytes > 0 ? bytes : 0} bytes of audio named ${fname}.` };
    return { status: 200, contentType: 'application/json', body: sealer.seal(enc.encode(JSON.stringify(out))), headers: { 'ehbp-response-nonce': sealer.nonceHex } };
  }
  async report(model: string, nonce: string) {
    if (!MOCK_B_MODELS.some((m) => m.id === model) && !MOCK_B_AUDIO.some((m) => m.id === model)) return { status: 404, contentType: 'application/json', body: enc.encode('{"error":"unknown model"}') };
    return { status: 200, contentType: 'application/json', body: enc.encode(JSON.stringify(makeMockEhbpReport(this.root, model, nonce, this.key.pk))) };
  }
  async chat(model: string, headers: Record<string, string>, body: Uint8Array) {
    if (headers['x-r0-enclave-host'] !== MOCK_EHBP_HOST) return { status: 400, contentType: 'application/json', stream: errStream('unknown enclave host') };
    let req;
    try { req = openRequest(KEM_XWING, this.key.sk, headers['ehbp-encapsulated-key'] ?? '', body); }
    catch { return { status: 400, contentType: 'application/json', stream: errStream('could not decrypt request') }; }
    const payload = JSON.parse(dec.decode(req.plaintext));
    const no = templateError(payload);
    if (no) return { status: 400, contentType: 'application/json', stream: errStream(no) };
    const answer = demoAnswer(payload).replace('This is **demo mode**.', `This is **demo mode** (simulated provider B${payload.reasoning_effort ? `, thinking: ${payload.reasoning_effort}` : ''}).`);
    // U-websearch demo: canned search records in the real format, the first one cut across two pieces. Nothing is searched.
    const asked = String(payload.messages?.at(-1)?.content ?? '');
    const searched = !!payload.web_search_options && !asked.includes('#nosearch');
    const mark = (o: object) => `\n<tinfoil-event>${JSON.stringify({ type: 'tinfoil.web_search_call', item_id: 'ws_1', ...o })}</tinfoil-event>\n`;
    const action = { type: 'search', query: `${asked.slice(0, 60)} jane@example.org` };
    const found = [{ url: 'https://news.example/simulated-result', title: 'A simulated result' }, { url: 'https://docs.example/second', title: '' }];
    const m1 = mark({ status: 'in_progress', action });
    const pre = searched ? [m1.slice(0, 12), m1.slice(12), mark({ status: 'completed', action, sources: found, pii: { masked: true, redacted_query: asked.slice(0, 60), redactions: [] } })] : [];
    const sealer = responseSealer(req);
    const delay = this.delayMs;
    const id = 'chatcmpl-demob-' + bytesToHex(randomBytes(6));
    async function* gen() {
      const parts = [...pre, ...(answer.match(/\S+\s*|\s+/g) ?? [])];
      for (const p of parts) {
        const ev = { id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: payload.model, choices: [{ index: 0, delta: { content: p }, finish_reason: null }] };
        yield sealer.seal(enc.encode(`data: ${JSON.stringify(ev)}\n\n`));
        if (delay) await sleep(delay);
      }
      yield sealer.seal(enc.encode(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model: payload.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: parts.length } })}\n\ndata: [DONE]\n\n`));
    }
    return { status: 200, contentType: 'text/event-stream', stream: gen(), searches: () => (searched ? 1 : 0), headers: { 'ehbp-response-nonce': sealer.nonceHex } };
  }
}
