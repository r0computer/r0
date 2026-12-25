// Second provider: Tinfoil. Its router runs in a confidential VM with a published, signed code release; request and
// response bodies are sealed end to end with EHBP to an HPKE key that the router's attestation endorses (the browser
// checks the attestation and seals; r0 only forwards). Attestation is public, so r0 offers it for checking even
// without an API key; answers need TINFOIL_API_KEY in provider.env.
import type { Upstream, ModelInfo, AudioModelInfo, UpstreamReply } from './types.ts';
import { log } from '../log.ts';
import { verifyTinfoilDocument, TINFOIL_HOST_RE, TINFOIL_PROVIDER } from '../../../attest/src/tinfoil.ts';
import { newNonce } from '../../../attest/src/near.ts';
import { familyOf, creditsFromPrices, creditsPer64kFromPrice } from './nearCatalog.ts';
import { KEEP_UNCHECKED_ROUNDS } from './near.ts';
import { loadList, saveList } from './savedList.ts';
import { trailerPost, fetchPost, searchCalls, DailyCount, SEARCHES_PER_DAY, type TrailerPost } from './trailerPost.ts';

/** Tinfoil charges 0.05 USD once per request in which a search ran. */
export const SEARCH_CREDITS = 50;
export const TINFOIL_ATC = 'https://atc.tinfoil.sh';
export const TINFOIL_MODEL_PREFIX = 'tinfoil/';

/** r0 ids are prefixed so they never collide with another provider's ids. Credits: 1 credit = 0.001 USDC per message. */
export const TINFOIL_CANDIDATES: ModelInfo[] = [
  { id: 'tinfoil/deepseek-v4-1-flash-1214', name: 'DeepSeek V4.1 Flash 1214', provider: TINFOIL_PROVIDER, credits: 3, creditsPer64k: creditsPer64kFromPrice(0.6e-6), context: 131072, maxOutput: 4096, weights: 'deepseek-ai/DeepSeek-V4.1-Flash-1214', family: familyOf('deepseek-ai/DeepSeek-V4.1-Flash-1214'), e2ee: 'ehbp' },
  { id: 'tinfoil/gpt-oss-120b', name: 'gpt-oss 120B', provider: TINFOIL_PROVIDER, credits: 1, creditsPer64k: creditsPer64kFromPrice(0.15e-6), context: 131072, maxOutput: 4096, weights: 'openai/gpt-oss-120b', family: familyOf('openai/gpt-oss-120b'), e2ee: 'ehbp' },
  // U-gemmaimages (2026-12-22): the provider marks it multimodal; one live image check passed before images: true.
  { id: 'tinfoil/gemma4-31b', name: 'Gemma 4 31B', provider: TINFOIL_PROVIDER, credits: 2, creditsPer64k: creditsPer64kFromPrice(0.4e-6), context: 131072, maxOutput: 4096, weights: 'google/gemma-4-31B-it', family: familyOf('google/gemma-4-31B-it'), e2ee: 'ehbp', images: true },
  // P6i (2026-12-21): more chat models from Tinfoil's public list; credits from Tinfoil's token prices with r0's formula
  // (creditsFromPrices). Not added: gpt-oss-safeguard-120b (a classifier).
  { id: 'tinfoil/deepseek-v4-1-flash', name: 'DeepSeek V4.1 Flash 1017', provider: TINFOIL_PROVIDER, credits: 3, creditsPer64k: creditsPer64kFromPrice(0.6e-6), context: 131072, maxOutput: 4096, weights: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', family: familyOf('deepseek-ai/DeepSeek-V4.1-Flash-1017'), e2ee: 'ehbp' },
  { id: 'tinfoil/glm-5-3', name: 'GLM 5.3', provider: TINFOIL_PROVIDER, credits: creditsFromPrices(1.8e-6, 5.75e-6), creditsPer64k: creditsPer64kFromPrice(1.8e-6), context: 131072, maxOutput: 4096, weights: 'zai-org/GLM-5.3', family: familyOf('zai-org/GLM-5.3'), e2ee: 'ehbp' },
  { id: 'tinfoil/kimi-k3-1-pro', name: 'Kimi K3.1 Pro', provider: TINFOIL_PROVIDER, credits: creditsFromPrices(4e-6, 20e-6), creditsPer64k: creditsPer64kFromPrice(4e-6), context: 131072, maxOutput: 4096, weights: 'moonshotai/Kimi-K3.1-Pro', family: familyOf('moonshotai/Kimi-K3.1-Pro'), e2ee: 'ehbp' },
  // U-tinfoil64k (2026-12-22): extra credits per 64 KiB from each model's input price at Tinfoil, as the docs promise
  // (it was the default 1, so a long document to Kimi cost 1 credit for about 66 credits of provider cost).
  // U-inkling2 (2026-12-22): the provider marks it experimental, and r0 shows that word with it. Reads images.
  { id: 'tinfoil/inkling-2-small', name: 'Inkling 2 Small', provider: TINFOIL_PROVIDER, credits: creditsFromPrices(0.3e-6, 1e-6), creditsPer64k: creditsPer64kFromPrice(0.3e-6), context: 131072, maxOutput: 4096, weights: 'thinkingmachines/Inkling-2-Small', family: familyOf('thinkingmachines/Inkling-2-Small'), e2ee: 'ehbp', images: true, experimental: true },
  { id: 'tinfoil/llama3-3-70b', name: 'Llama 3.3 70B', provider: TINFOIL_PROVIDER, credits: creditsFromPrices(1.75e-6, 2.75e-6), creditsPer64k: creditsPer64kFromPrice(1.75e-6), context: 131072, maxOutput: 4096, weights: 'meta-llama/Llama-3.3-70B-Instruct', family: familyOf('meta-llama/Llama-3.3-70B-Instruct'), e2ee: 'ehbp' },
];

/** P6f: speech to text, sealed (EHBP) to the attested router like chat. Tinfoil charges 0.01 USD per request: 10 credits.
 *  1.4 MB of audio keeps the sealed request under the gateway's body limit (the web server in front takes 2 MB). */
export const TINFOIL_AUDIO_CANDIDATES: AudioModelInfo[] = [
  { id: 'tinfoil/whisper-large-v3-turbo', name: 'Whisper large v3 turbo', provider: TINFOIL_PROVIDER, credits: 10, task: 'transcribe', maxBytes: 1_400_000, e2ee: 'ehbp', weights: 'openai/whisper-large-v3-turbo' },
  // P6h: text to speech, WAV out. 0.002 USD per request: 2 credits. The provider takes up to 2,000 characters; r0 sends
  // parts of at most 600 so the first sound comes quickly and each WAV stays a few MB.
  { id: 'tinfoil/voxtral-tts', name: 'Voxtral 4B TTS', provider: TINFOIL_PROVIDER, credits: 2, task: 'speak', maxBytes: 8_000, maxChars: 600, voices: ['neutral_female', 'neutral_male', 'casual_female', 'casual_male', 'cheerful_female'], e2ee: 'ehbp', weights: 'mistralai/Voxtral-4B-TTS-2603' },
];
/** P6h: a speech reply (WAV, about 48 KB per second) for 600 characters is well under this. */
const MAX_SPEECH_REPLY = 16_000_000;
/** The multipart type the app sends; only the boundary varies (it is random and says nothing about the content). */
export const AUDIO_CONTENT_TYPE = /^multipart\/form-data; boundary=[0-9A-Za-z_-]{16,70}$/;
const MAX_AUDIO_REPLY = 2_000_000;

/** U-effort: the least thinking a listed model takes. The app's Quick setting sends it inside the sealed body. */
export const quickEffort = (listed: any): 'none' | 'low' | undefined =>
  listed?.reasoning === true && Array.isArray(listed.supported_efforts) ? (['none', 'low'] as const).find((e) => listed.supported_efforts.includes(e)) : undefined;

/** U-speed2 (live, 2026-12-23): Tinfoil models where the least thinking measured faster ("Why is the sky blue? Two
 *  sentences", first answer word): Kimi K3.1 Pro 2.2 -> 1.2 s at "low", GLM 5.3 2.7 -> 0.3 s, DeepSeek V4.1 Flash
 *  1.2 -> 0.7 s at "none". gpt-oss-120b already thinks a few words (no gain); Gemma, Inkling and Llama do not think. */
export const TINFOIL_QUICK_AUTO = new Set(['kimi-k3-1-pro', 'glm-5-3', 'deepseek-v4-1-flash', 'deepseek-v4-1-flash-1214']);
export const quickMarks = (id: string, quick: unknown) => (quick === 'none' || quick === 'low' ? { quick, ...(TINFOIL_QUICK_AUTO.has(id.slice(TINFOIL_MODEL_PREFIX.length)) ? { quickAuto: true as const } : {}) } : {});

const json = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));

/** Fetches a router attestation document for the browser's nonce: { host, document } (document = raw JSON text). */
export async function fetchRouterReport(fetchImpl: typeof fetch, nonce: string): Promise<{ status: number; body: Uint8Array; contentType: string }> {
  const r = await fetchImpl(`${TINFOIL_ATC}/router-attestation?nonce=${nonce}`, { signal: AbortSignal.timeout(30_000) });
  const host = (r.headers.get('tinfoil-router-host') ?? '').toLowerCase();
  const text = await r.text();
  if (!r.ok || text.length > 4_000_000) return { status: r.ok ? 502 : r.status, contentType: 'application/json', body: json({ error: 'attestation unavailable' }) };
  return { status: 200, contentType: 'application/json', body: json({ provider: TINFOIL_PROVIDER, host, document: text }) };
}

/** Whether the router's verification lets the gateway offer its models: verified, or partly verified where the only
 *  warning is r0's AMD advisory floor (the app shows it; strict mode and automatic failover refuse it). */
export function routerUsable(v: { state: string; checks: { id: string; status: string }[] }): boolean {
  return v.state === 'verified' || (v.state === 'degraded' && v.checks.every((c) => c.status !== 'warn' || c.id === 'amd'));
}

export class TinfoilUpstream implements Upstream {
  name = TINFOIL_PROVIDER;
  mode = 'live' as const;
  private available: ModelInfo[] = [];
  private availableAudio: AudioModelInfo[] = [];
  private misses = 0; // rounds in a row that could not check (provider unreachable)
  constructor(private apiKey: string, private fetchImpl: typeof fetch = fetch, private candidates = TINFOIL_CANDIDATES, private now?: () => Date, private audioCandidates = TINFOIL_AUDIO_CANDIDATES, private post: TrailerPost = fetchImpl === fetch ? trailerPost : fetchPost(fetchImpl), readonly unpaid = new DailyCount(), private file?: string) {
    // U-restart: names, prices and limits come from this build; only what the check found is taken from the file.
    const saved = new Map(loadList<any>(file, (now?.() ?? new Date()).getTime(), (id) => id.startsWith(TINFOIL_MODEL_PREFIX)).map((m) => [m.id, m]));
    this.available = candidates.filter((c) => saved.has(c.id)).map((c) => { const { checkedAt, checkedPartly, quick } = saved.get(c.id); return { ...c, checkedAt, ...(checkedPartly === true ? { checkedPartly: true } : {}), ...quickMarks(c.id, quick) }; });
    this.availableAudio = audioCandidates.filter((c) => saved.has(c.id));
  }
  /** U-websearch: sell web search with this provider's chat models (off until switched on), and today's count. */
  webSearch = false;
  readonly searched = new DailyCount(SEARCHES_PER_DAY);

  /** Offers models only while the router attestation verifies here too and the provider lists them. The one warning
   *  that does not withdraw them is r0's AMD advisory floor: the browser shows it ("Partly verified"), strict mode and
   *  automatic failover refuse it, as with Intel's out-of-date verdicts, so only a user who picks it uses it.
   *  U-delist: the router check needs no other service, so a report that does not pass is a real failure and takes the
   *  models off the list at once. A round that could not check keeps them for KEEP_UNCHECKED_ROUNDS rounds, like NEAR. */
  async refresh(nonce = newNonce()): Promise<void> {
    let ok: ModelInfo[] = [];
    let okAudio: AudioModelInfo[] = [];
    let verdict = false;
    try {
      const rep = await fetchRouterReport(this.fetchImpl, nonce);
      const v = rep.status === 200 ? await verifyTinfoilDocument(JSON.parse(new TextDecoder().decode(rep.body)), nonce, 'router', this.now?.()) : undefined;
      if (v && routerUsable(v)) {
        const m = await this.fetchImpl(`https://${v.identity!.host}/v1/models`, { signal: AbortSignal.timeout(30_000) });
        const list = m.ok ? ((await m.json()) as any)?.data : undefined;
        verdict = Array.isArray(list) && list.length > 0; // an empty list is a provider blip, not a verdict on every model
        const ids = new Map<string, any>((verdict ? list : []).map((x: any) => [x?.id, x]));
        // P3c: stamp the router check on its models, so the picker can say what is known while the browser checks.
        const at = (this.now?.() ?? new Date()).toISOString(), partly = v.state !== 'verified';
        ok = this.candidates.filter((c) => ids.has(c.id.slice(TINFOIL_MODEL_PREFIX.length))).map((c) => {
          const quick = quickEffort(ids.get(c.id.slice(TINFOIL_MODEL_PREFIX.length)));
          return { ...c, checkedAt: at, ...(partly ? { checkedPartly: true } : {}), ...quickMarks(c.id, quick) };
        });
        okAudio = this.audioCandidates.filter((c) => ids.has(c.id.slice(TINFOIL_MODEL_PREFIX.length)));
      } else { verdict = !!v; log({ event: 'tinfoil_attest', reason: v?.state ?? 'unreachable' }); }
    } catch { /* could not check */ }
    this.misses = verdict ? 0 : this.misses + 1;
    if (verdict || this.misses > KEEP_UNCHECKED_ROUNDS) {
      this.available = ok; this.availableAudio = okAudio;
      if (verdict) saveList(this.file, [...ok, ...okAudio.map((m) => ({ id: m.id, checkedAt: (this.now?.() ?? new Date()).toISOString() }))]);
    }
    log({ event: 'tinfoil_models', count: ok.length });
  }
  models() {
    if (this.unpaid.over) return [];
    return this.webSearch && !this.searched.over ? this.available.map((m) => ({ ...m, webSearch: SEARCH_CREDITS })) : this.available;
  }
  audioModels() { return this.availableAudio; }

  /** P6f: a sealed multipart request to /v1/audio/transcriptions at the router the browser checked. */
  async audio(model: string, headers: Record<string, string>, body: Uint8Array): Promise<UpstreamReply> {
    const err = (status: number, error: string): UpstreamReply => ({ status, contentType: 'application/json', body: json({ error }) });
    const host = headers['x-r0-enclave-host'] ?? '', ctype = headers['x-r0-content-type'] ?? '';
    const m = this.availableAudio.find((x) => x.id === model);
    if (!m) return err(404, 'unknown model');
    if (!TINFOIL_HOST_RE.test(host)) return err(400, 'unknown enclave host');
    const speak = m.task === 'speak';
    if (speak ? ctype !== 'application/json' : !AUDIO_CONTENT_TYPE.test(ctype)) return err(400, 'bad content type');
    const max = speak ? MAX_SPEECH_REPLY : MAX_AUDIO_REPLY;
    const r = await this.fetchImpl(`https://${host}/v1/audio/${speak ? 'speech' : 'transcriptions'}`, {
      method: 'POST',
      headers: { 'content-type': ctype, 'ehbp-encapsulated-key': headers['ehbp-encapsulated-key'], authorization: `Bearer ${this.apiKey}`, 'x-tinfoil-model': model.slice(TINFOIL_MODEL_PREFIX.length) },
      body: body as any,
      signal: AbortSignal.timeout(300_000),
    });
    const parts: Uint8Array[] = []; let n = 0;
    const reader = r.body?.getReader();
    if (reader) for (;;) { const { value, done } = await reader.read(); if (done) break; if (value) { n += value.length; if (n > max) { await reader.cancel().catch(() => {}); return err(502, 'answer too large'); } parts.push(value); } }
    const out = new Uint8Array(n); let i = 0; for (const p of parts) { out.set(p, i); i += p.length; }
    const nonce = r.headers.get('ehbp-response-nonce');
    return { status: r.status, contentType: r.headers.get('content-type') ?? 'application/octet-stream', body: out, headers: nonce ? { 'ehbp-response-nonce': nonce } : {} };
  }

  report(_model: string, nonce: string) { return fetchRouterReport(this.fetchImpl, nonce); }

  /** U-bind: r0 cannot read the sealed body, so the paid model, its output limit and one answer per request are sent as
   *  headers the router enforces on the body it opens (another model inside is refused before anything runs). Without
   *  them a changed client could pay for a cheap model and ask for an expensive one. They say nothing r0 does not know. */
  async chat(model: string, headers: Record<string, string>, body: Uint8Array) {
    const host = headers['x-r0-enclave-host'] ?? '';
    const m = this.candidates.find((x) => x.id === model);
    if (!m) return { status: 404, contentType: 'application/json', stream: (async function* () { yield json({ error: 'unknown model' }); })() };
    if (!TINFOIL_HOST_RE.test(host)) return { status: 400, contentType: 'application/json', stream: (async function* () { yield json({ error: 'unknown enclave host' }); })() };
    const paid = headers['x-r0-search'] === '1';
    // The place is taken before the request runs, so many at once cannot pass the day's limit, and given back when no
    // search happened, so requests that cost nothing cannot use the day up for everyone.
    const giveBack = paid ? this.searched.reserve() : undefined;
    if (paid && !giveBack) return { status: 503, contentType: 'application/json', stream: (async function* () { yield json({ error: 'web search is used up for today' }); })() };
    const r = await this.post(`https://${host}/v1/chat/completions`, {
      'content-type': 'application/json', 'ehbp-encapsulated-key': headers['ehbp-encapsulated-key'], authorization: `Bearer ${this.apiKey}`,
      'x-tinfoil-model': model.slice(TINFOIL_MODEL_PREFIX.length), 'x-tinfoil-max-output-tokens': String(Math.min(m.maxOutput, Number(headers['x-r0-max-output']) || m.maxOutput)), 'x-tinfoil-completion-count': '1',
      'x-tinfoil-request-usage-metrics': 'true', ...(paid ? { 'x-tinfoil-events': 'web_search' } : {}),
    }, body).catch((e) => { giveBack?.(); throw e; });
    if (r.status >= 400) giveBack?.();
    let searches: number | undefined;
    const it = r.body[Symbol.asyncIterator]();
    const meter = () => {
      const usage = r.trailers()['x-tinfoil-usage-metrics'] ?? r.headers['x-tinfoil-usage-metrics'];
      if (usage) searches = searchCalls(usage);
      if (searches === 0) giveBack?.();
      if (searches && !paid) log({ event: 'search_unpaid', count: this.unpaid.add() });
    };
    async function* gen() {
      let ended = false;
      try {
        for (;;) { const { value, done } = await it.next(); if (done) { ended = true; return; } if (value) yield value; }
      } catch (e) { ended = true; throw e; } finally {
        // The usage line comes last. When the reader left early (Stop), the rest is read and dropped to get to it.
        if (ended) meter(); else void (async () => { while (!(await it.next()).done); meter(); })().catch(() => {});
      }
    }
    const nonce = r.headers['ehbp-response-nonce'];
    return { status: r.status, contentType: r.headers['content-type'] ?? 'application/octet-stream', stream: gen(), searches: () => searches, headers: (nonce ? { 'ehbp-response-nonce': nonce } : {}) as Record<string, string> };
  }
}
