// Live upstream: NEAR AI Cloud. The gateway adds the API key and forwards the E2EE v4 envelope unchanged.
// Which models are offered: every page of NEAR's catalog is read, screened by r0's rules (no closed, proxied,
// abliterated or non-chat models), and each remaining model's attestation is fetched with a fresh nonce and run
// through r0's full check (the code the browser runs). Only models whose check does not fail are offered. This runs
// at start and every hour (SwitchingUpstream), so new verified models appear and failing ones disappear without a deploy.
import type { Upstream, ModelInfo, ImageModelInfo, UpstreamReply } from './types.ts';
import { log } from '../log.ts';
import { newNonce } from '../../../attest/src/near.ts';
import type { VerificationResult } from '../../../attest/src/types.ts';
import { fullCheck, type ReportVerifier } from '../fullCheck.ts';
import type { KdsFetcher } from '../amdKds.ts';
import { loadList, saveList } from './savedList.ts';
import { fetchCatalog, screen, screenImage, kindOf, toModelInfo, toImageModelInfo, nearQuick, type CatalogEntry, type ModelKind } from './nearCatalog.ts';

export const NEAR_BASE = 'https://cloud-api.near.ai';

/** Models r0 offered before the catalog was read; used only if the catalog cannot be read on the first run. They are still checked. */
export const NEAR_CANDIDATES: ModelInfo[] = [
  { id: 'Qwen/Qwen3.8-27B', name: 'Qwen 3.8 27B', provider: 'near-ai', credits: 2, context: 131072, maxOutput: 4096 },
  { id: 'z-ai/glm-5.3-flash', name: 'GLM 5.3 Flash', provider: 'near-ai', credits: 2, context: 131072, maxOutput: 4096 },
  { id: 'Qwen/Qwen3.6-35B-A3B-FP8', name: 'Qwen 3.6 35B A3B', provider: 'near-ai', credits: 1, context: 65536, maxOutput: 4096 },
];

/** The result of checking one catalog model, for docs/models.md and logs. */
export interface ModelCheck { id: string; name: string; kind: ModelKind; offered: boolean; why: string; state?: VerificationResult['state'] }

/** The first failing check of a result, as one plain sentence. */
export function failReason(v: VerificationResult): string {
  const fails = v.checks.filter((c) => c.status === 'fail');
  if (fails.length === 1 && fails[0].id === 'e2ee') {
    const vm = v.checks.find((c) => c.id === 'compose')?.detail?.split(';')[0] ?? 'VM image';
    return `enclave verified at a second provider (Intel TDX, ${vm}, ${v.identity?.gpuCount ?? 0} GPUs; model code not measured), but not listed: ${fails[0].detail}`;
  }
  const bad = fails[0];
  return bad ? `attestation check failed: ${bad.label}${bad.detail ? ` (${bad.detail})` : ''}` : 'attestation check failed';
}

/** True when the check failed only because a service it needs could not be reached (AMD's key service refused or
 *  was down): that says nothing about the enclave, so it is not a verdict. The browser still refuses to send. */
export function notReached(v: VerificationResult): boolean {
  const fails = v.checks.filter((c) => c.status === 'fail');
  return fails.length > 0 && fails.every((c) => /AMD key service unavailable|AMD's key service was not reachable/.test(c.detail ?? ''));
}

/** A listed model whose check reaches no verdict stays listed for this many hourly rounds, then is dropped. */
export const KEEP_UNCHECKED_ROUNDS = 2;
/** While the catalog cannot be read, a model stays listed this long after its last passed check, then goes. */
export const KEEP_UNCHECKED_MS = 3 * 3600_000;

/** A sealed 1024x1024 PNG is about 4 MB as hex; anything far larger is refused. */
export const MAX_IMAGE_REPLY = 8_000_000;
async function readCapped(r: Response, max: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = []; let n = 0;
  const reader = r.body?.getReader();
  if (reader) for (;;) {
    const { value, done } = await reader.read(); if (done) break;
    if (value) { n += value.length; if (n > max) { await reader.cancel().catch(() => {}); throw Object.assign(new Error('answer too large'), { name: 'TooLarge' }); } parts.push(value); }
  }
  const out = new Uint8Array(n); let i = 0; for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}

/** U-speed2: thinking marks come from the current code, not from a saved list. */
export function withQuick<T extends { id: string; quick?: string; quickAuto?: boolean }>(info: T): T {
  const { quick: _q, quickAuto: _a, ...rest } = info;
  return { ...rest, ...nearQuick(info.id) } as T;
}

export class NearUpstream implements Upstream {
  name = 'near-ai';
  mode = 'live' as const;
  private available: ModelInfo[] = [];
  /** P6g: image models whose full check passed in the last round. */
  private availableImages: ImageModelInfo[] = [];
  /** Result of the last catalog check, one entry per catalog model. */
  lastCheck?: { at: string; results: ModelCheck[] };
  private verify: ReportVerifier;
  /** U-restart: where the checked list is kept between starts. */
  private file?: string;
  constructor(private apiKey: string, private fetchImpl: typeof fetch = fetch, private base = NEAR_BASE,
    opts: { verify?: ReportVerifier; engineBlocks?: () => any[]; listAmd?: boolean; amdKds?: KdsFetcher; file?: string; nrasApiKey?: () => string | undefined; now?: () => number } = {}) {
    this.file = opts.file;
    this.now = opts.now ?? Date.now;
    // U-speed: marks added after a list was saved apply to it too (the list is rebuilt every hour anyway).
    for (const m of loadList<any>(this.file, Date.now(), () => true)) (m.kind === 'image' ? this.availableImages : this.available).push(m.kind === 'image' || !m.info ? m.info : withQuick(m.info));
    this.verify = opts.verify ?? fullCheck({ fetchImpl, engineBlocks: opts.engineBlocks, amdKds: opts.amdKds, nrasApiKey: opts.nrasApiKey });
    this.listAmd = opts.listAmd ?? false;
  }
  /** Models on AMD SEV-SNP are listed only after an end-to-end encrypted message to one has been seen to work. */
  private listAmd: boolean;
  /** Rounds in a row a listed model could not be checked. */
  private misses = new Map<string, number>();
  private now: () => number;

  /** Checks one catalog entry: screening first, then a fresh attestation through the full check. */
  async check(e: CatalogEntry, at: string): Promise<{ result: ModelCheck; model?: ModelInfo; image?: ImageModelInfo; verdict: boolean }> {
    const base = { id: e.id, name: e.name, kind: kindOf(e) };
    const isImage = base.kind === 'image generation';
    const why = isImage ? screenImage(e) : screen(e);
    if (why) return { result: { ...base, offered: false, why }, verdict: true };
    const nonce = newNonce();
    try {
      const r = await this.report(e.id, nonce);
      if (r.status !== 200) return { result: { ...base, offered: false, why: `no attestation report (provider returned ${r.status})` }, verdict: false };
      const v = await this.verify(r.body, nonce, e.id);
      if (v.state === 'failed' && notReached(v)) return { result: { ...base, offered: false, why: `attestation could not be checked this round (${v.checks.find((c) => c.status === 'fail')!.detail})` }, verdict: false };
      if (v.state === 'failed') return { result: { ...base, offered: false, why: failReason(v), state: v.state }, verdict: true };
      if (!this.listAmd && v.identity?.teeType?.startsWith('AMD')) return { result: { ...base, offered: false, why: 'attestation verified on AMD SEV-SNP; listed once an end-to-end encrypted test message to it succeeds (soon)', state: v.state }, verdict: true };
      const why = v.state === 'verified' ? 'attestation verified (full check)' : 'attestation verified with warnings (shown in the app)';
      if (isImage) return { result: { ...base, offered: true, why, state: v.state }, image: toImageModelInfo(e, this.name, at), verdict: true };
      return { result: { ...base, offered: true, why, state: v.state }, model: toModelInfo(e, this.name, at), verdict: true };
    } catch (err: any) {
      return { result: { ...base, offered: false, why: `attestation could not be checked (${String(err?.message ?? err).slice(0, 160)})` }, verdict: false };
    }
  }

  async refresh(): Promise<void> {
    const at = new Date(this.now()).toISOString();
    let entries: CatalogEntry[];
    try { entries = await fetchCatalog(this.fetchImpl, this.base); } catch {
      log({ event: 'near_catalog_failed' });
      // Keep the last checked list, but not without end: a model whose last passed check is older than
      // KEEP_UNCHECKED_MS goes (as at Chutes), so a catalog down for hours cannot keep a model listed.
      if (this.available.length || this.availableImages.length) {
        const fresh = (m: { checkedAt?: string }) => this.now() - Date.parse(m.checkedAt ?? '') < KEEP_UNCHECKED_MS;
        this.available = this.available.filter(fresh); this.availableImages = this.availableImages.filter(fresh);
        this.saveLists();
        return;
      }
      entries = NEAR_CANDIDATES.map((m) => ({ id: m.id, name: m.name, context: m.context, maxOutput: m.maxOutput, inputs: ['text'], outputs: ['text'], inPrice: 0, outPrice: 0, attestationSupported: true, providerType: 'vllm' }));
    }
    const ok: ModelInfo[] = [];
    const images: ImageModelInfo[] = [];
    const results: ModelCheck[] = [];
    let verdicts = 0;
    for (const e of entries) { // one after another: keeps load on the provider and attestation services low
      const c = await this.check(e, at);
      if (kindOf(e) === 'image generation') {
        // P6g: listed after a check that passed this round; one that could not be checked stays for a few rounds like
        // chat models; one screened out or failed goes at once.
        if (c.image) { images.push(c.image); this.misses.delete(e.id); }
        else if (!c.verdict && !screenImage(e)) {
          const prev = this.availableImages.find((m) => m.id === e.id);
          const n = (this.misses.get(e.id) ?? 0) + 1;
          if (prev && n <= KEEP_UNCHECKED_ROUNDS) { images.push(prev); this.misses.set(e.id, n); c.result = { ...c.result, offered: true, why: `${c.result.why}; still listed from the check at ${prev.checkedAt ?? 'an earlier round'}` }; }
          else this.misses.delete(e.id);
        } else this.misses.delete(e.id);
        results.push(c.result);
        continue;
      }
      if (c.model) { ok.push(c.model); this.misses.delete(e.id); }
      else if (!c.verdict && !screen(e)) {
        // Could not be checked (a service was unreachable): a model listed before stays for a few rounds, with its
        // last checked time, so one rate-limited round does not make it vanish. Every browser still checks it itself.
        const prev = this.available.find((m) => m.id === e.id);
        const n = (this.misses.get(e.id) ?? 0) + 1;
        if (prev && n <= KEEP_UNCHECKED_ROUNDS) { ok.push(prev); this.misses.set(e.id, n); c.result = { ...c.result, offered: true, why: `${c.result.why}; still listed from the check at ${prev.checkedAt ?? 'an earlier round'}` }; }
        else this.misses.delete(e.id);
      }
      results.push(c.result);
      if (c.verdict && !screen(e)) verdicts++;
    }
    this.lastCheck = { at, results };
    // Per model: failed, screened out or gone from the catalog means gone here; a model that could not be checked was
    // kept above for KEEP_UNCHECKED_ROUNDS rounds. (Keeping the whole last list when nothing reached a verdict let an
    // attestation outage keep every model listed for ever.)
    this.available = ok;
    this.availableImages = images;
    this.saveLists();
    log({ event: 'near_models', count: ok.length, reason: `${images.length} images` });
  }
  private saveLists() {
    const keep = (kind: string) => (info: { id: string; checkedAt?: string }) => ({ id: info.id, checkedAt: info.checkedAt, kind, info });
    saveList(this.file, [...this.available.map(keep('chat')), ...this.availableImages.map(keep('image'))]);
  }
  models() { return this.available; }
  imageModels() { return this.availableImages; }

  /** P6g: forwards a sealed (E2EE v4) image request; the reply is one sealed JSON object holding the PNG. */
  async image(model: string, e2eeHeaders: Record<string, string>, envelope: Uint8Array): Promise<UpstreamReply> {
    if (!this.availableImages.some((m) => m.id === model)) return { status: 404, contentType: 'application/json', body: new TextEncoder().encode('{"error":"unknown model"}') };
    const r = await this.fetchImpl(`${this.base}/v1/images/generations`, {
      method: 'POST',
      headers: { ...e2eeHeaders, 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      body: envelope as any,
      signal: AbortSignal.timeout(180_000),
    });
    return { status: r.status, contentType: r.headers.get('content-type') ?? 'application/json', body: await readCapped(r, MAX_IMAGE_REPLY) };
  }

  async report(model: string, nonce: string) {
    const r = await this.fetchImpl(`${this.base}/v1/attestation/report?model=${encodeURIComponent(model)}&signing_algo=ed25519&nonce=${nonce}`, { signal: AbortSignal.timeout(30_000) });
    return { status: r.status, contentType: 'application/json', body: new Uint8Array(await r.arrayBuffer()) };
  }

  async chat(_model: string, e2eeHeaders: Record<string, string>, envelope: Uint8Array) {
    const r = await this.fetchImpl(`${this.base}/v1/chat/completions`, {
      method: 'POST',
      headers: { ...e2eeHeaders, 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      body: envelope as any,
      signal: AbortSignal.timeout(300_000),
    });
    const reader = r.body?.getReader();
    async function* gen() {
      if (!reader) return;
      // Left early (Stop): the provider is told, so it does not go on with an answer nobody reads.
      try { for (;;) { const { value, done } = await reader.read(); if (done) return; if (value) yield value; } } finally { reader.cancel().catch(() => {}); }
    }
    return { status: r.status, contentType: r.headers.get('content-type') ?? 'application/octet-stream', stream: gen() };
  }

  /** Enclave signature over sha256(request):sha256(response) for a completed chat id. */
  async signature(chatId: string, model: string) {
    const r = await this.fetchImpl(`${this.base}/v1/signature/${encodeURIComponent(chatId)}?model=${encodeURIComponent(model)}&signing_algo=ed25519`, { headers: { authorization: `Bearer ${this.apiKey}` }, signal: AbortSignal.timeout(30_000) });
    return { status: r.status, contentType: 'application/json', body: new Uint8Array(await r.arrayBuffer()) };
  }
}
