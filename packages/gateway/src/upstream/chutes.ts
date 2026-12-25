// P6b: second TEE provider reached directly (Chutes). Its evidence is public, so r0 offers it for checking before it
// has an API key ("attest-only"); answers (P6c) need CHUTES_API_KEY in provider.env. The gateway passes the
// provider's answers through unchanged, wrapped with the chute id and the provider's published image list; the
// device checks everything itself (packages/attest/src/chutesDirect.ts).
import fs from 'node:fs';
import { nameFromWeights } from './modelName.ts';
import { CHUTES_PROVIDER, unknownChutesImage } from '../../../attest/src/chutesDirect.ts';
import { refusedReason } from '../../../attest/src/modelPolicy.ts';
import { newNonce } from '../../../attest/src/near.ts';
import type { VerificationResult } from '../../../attest/src/types.ts';
import type { Upstream, ModelInfo, UpstreamStream } from './types.ts';
import { log } from '../log.ts';
import { EvidenceDesk, askAgain, retryAfterOf } from './evidenceDesk.ts';

export const CHUTES_API = 'https://api.chutes.ai';
/** Chute used for the provider-level check before r0 has a key: a small, cheap model with many instances. */
export const CHUTES_PROBE = { chuteId: 'f4b3e1af-1a2d-5791-b824-9e2432cb6d3e', model: 'chutes/Qwen/Qwen4-35B-A3B-TEE' };
export const CHUTES_LLM = 'https://llm.chutes.ai';
export const CHUTES_PREFIX = 'chutes/';
/** A single-use invocation token: header-safe characters only. P6d: since 2026-12-20 the provider's tokens carry a
 *  '.' (41 chars); the earlier filter dropped every one, so no Chutes model could be checked or listed. */
export const CHUTES_TOKEN = /^[A-Za-z0-9._~-]{8,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX = 8_000_000;
export const CHUTES_BUSY = 'the provider is limiting how often its attestation can be fetched; try again in a minute';
const json = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));

let digestCache: { at: number; items: any[] } | undefined;
/** The provider's published image digests (public), cached 10 minutes; [] when unavailable. */
export async function imageDigests(fetchImpl: typeof fetch, chuteId: string, now = Date.now()): Promise<{ version: string; image_digest: string }[] | undefined> {
  if (!digestCache || now - digestCache.at > 600_000) {
    try {
      const r = await fetchImpl(`${CHUTES_API}/chutes/image_digests`, { signal: AbortSignal.timeout(20_000) });
      if (r.ok) digestCache = { at: now, items: ((await r.json()) as any)?.items ?? [] };
    } catch { /* keep the old list, or none */ }
  }
  if (!digestCache) return undefined;
  const c = digestCache.items.find((x: any) => x?.chute_id === chuteId);
  return Array.isArray(c?.versions) ? c.versions.filter((v: any) => typeof v?.image_digest === 'string').slice(0, 50) : [];
}

const desk = new EvidenceDesk();

/** One instance's evidence for the browser's nonce, wrapped. Prefers an instance on a VM image that names its
 *  workload (it carries a `workload`); the device decides the layout from the measured image, not from this choice. */
export async function fetchChutesEvidence(fetchImpl: typeof fetch, chuteId: string, model: string, nonce: string, extra: { apiKey?: string; instance?: ChutesInstance; desk?: EvidenceDesk;
  /** P6j: the asker can check a shared report (nonceBatch.ts). */ batch?: boolean;
  /** P6d: picks the instance after the evidence arrived (from the instances that have evidence), so its single-use
   *  tokens are fresh when the device gets the report; the evidence queue can take a minute. */
  choose?: (withEvidence: string[], n: number) => Promise<ChutesInstance | undefined> } = {}): Promise<{ status: number; body: Uint8Array; contentType: string }> {
  if (!UUID.test(chuteId) || !/^[0-9a-f]{64}$/.test(nonce)) return { status: 400, contentType: 'application/json', body: json({ error: 'bad request' }) };
  try {
    const [r, digests] = await Promise.all([
      // P6d: this route answers 401 to a Bearer key; it takes the key as X-API-Key (the instance routes take Bearer).
      (extra.desk ?? desk).get(`${chuteId} ${extra.apiKey ? 'key' : 'public'}`, nonce, !!extra.batch, (n, signal) => fetchImpl(`${CHUTES_API}/chutes/${chuteId}/evidence?nonce=${n}`, { headers: extra.apiKey ? { 'x-api-key': extra.apiKey } : {}, signal })),
      imageDigests(fetchImpl, chuteId),
    ]);
    // The provider limits how often its evidence can be fetched; say so, and when to ask again.
    if (!r.ok) return { status: 503, contentType: 'application/json', body: json({ error: CHUTES_BUSY, retryAfter: r.retryAfter }) };
    const text = r.text;
    if (r.status !== 200 || text.length > MAX) return { status: 502, contentType: 'application/json', body: json({ error: 'attestation unavailable' }) };
    const items: any[] = (JSON.parse(text) as any)?.evidence ?? [];
    if (extra.choose && !extra.instance) {
      const ids = items.map((e) => String(e?.instance_id ?? '')).filter((x) => UUID.test(x));
      const chosen = await extra.choose(ids, r.n);
      if (!chosen) return { status: 503, contentType: 'application/json', body: json({ error: 'no instance of this model is available right now' }) };
      extra = { ...extra, instance: chosen };
    }
    const want = extra.instance?.instance_id;
    const pick = want ? items.find((e) => e?.instance_id === want) : items.find((e) => e?.workload) ?? items[0];
    if (!pick) return { status: 502, contentType: 'application/json', body: json({ error: want ? 'the chosen instance did not answer' : 'no instance answered' }) };
    const instance = extra.instance ? { instance_id: extra.instance.instance_id, e2e_pubkey: extra.instance.e2e_pubkey, config_id: extra.instance.config_id } : undefined;
    return { status: 200, contentType: 'application/json', body: json({ provider: CHUTES_PROVIDER, model, chute_id: chuteId, evidence: pick, ...(r.batch ? { batch: r.batch } : {}), ...(instance ? { instance } : {}), ...(digests ? { image_digests: digests } : {}) }) };
  } catch {
    return { status: 502, contentType: 'application/json', body: json({ error: 'attestation unavailable' }) };
  }
}

export interface ChutesInstance { instance_id: string; e2e_pubkey: string; config_id?: string; version?: string; nonces: string[] }

/** Which catalog entries r0 may offer: confidential compute, open weights, safety training intact, not closed. */
export function chutesCandidate(m: any): string | undefined {
  const id = typeof m?.id === 'string' ? m.id : '';
  if (!id || m?.confidential_compute !== true) return 'not running in a TEE';
  if (/heretic|uncensored|abliterat/i.test(id)) return 'variant with its safety training removed';
  const why = refusedReason(id);
  if (why) return why;
  const pub = id.split('/')[0];
  if (!m.hugging_face_id && !['Qwen', 'zai-org', 'moonshotai', 'deepseek-ai'].includes(pub)) return 'weights not published';
  if (!UUID.test(String(m.chute_id ?? ''))) return 'no chute id';
  return undefined;
}

/** Credits per message (1 credit = 0.001 USDC) for about 2,000 tokens in and 1,000 out. */
export function chutesCredits(m: any): number {
  const p = m?.pricing ?? {};
  return Math.max(1, Math.ceil(((Number(p.prompt) || 0) * 2000 + (Number(p.completion) || 0) * 1000) / 1e6 / 0.001));
}

const FAMILY: Record<string, string> = { Qwen: 'Qwen', 'zai-org': 'GLM', moonshotai: 'Kimi', 'deepseek-ai': 'DeepSeek', thinkingmachines: 'Inkling', sn120: 'Affine', google: 'Gemma' };

/** Gateway check result usable for listing: nothing failed, fresh, key bound, GPUs checked; notes only on the
 *  provider's own setup (model identity on older images, unmeasured code, out-of-date Intel platform). */
export function chutesListable(v: VerificationResult): boolean {
  const st = (id: string) => v.checks.find((c) => c.id === id)?.status;
  return !v.checks.some((c) => c.status === 'fail') && st('fresh') === 'pass' && st('binding') === 'pass' && st('gpu') === 'pass'
    && v.checks.every((c) => c.status !== 'warn' || ['workload', 'code', 'intel'].includes(c.id));
}

/** Third provider with r0's key: models whose instance encryption ends inside the attested model VM. */
/** How old a passed check may be for its model to be listed at a restart (rounds run hourly). */
export const KEEP_LISTED_MS = 2 * 3600_000;
/** How long a model stays listed while its check cannot run (catalog down, provider limit): two hourly rounds and some. */
export const KEEP_UNCHECKED_MS = 3 * 3600_000;
/** In the first round after a restart, a remembered model checked more recently than this is not checked again: the
 *  provider gives one report per model and minute, and the devices need those right then. */
export const RECHECK_AFTER_MS = 45 * 60_000;

export class ChutesUpstream implements Upstream {
  name = CHUTES_PROVIDER;
  mode = 'live' as const;
  private available: ModelInfo[] = [];
  private chute = new Map<string, string>(); // r0 model id -> chute id
  private restored = new Set<string>(); // listed from disk, not yet seen by a round of this process
  private inst = new Map<string, { at: number; list: ChutesInstance[] }>();
  /** P6d: unused single-use tokens per instance, kept until they expire (the provider says 60 s), because each list
   *  call returns a random 5 of the model's instances and the checked one may not be among the next. */
  private held = new Map<string, { exp: number; nonces: string[] }>();

  constructor(private apiKey: string, private verify: (body: Uint8Array, nonce: string, model: string) => Promise<VerificationResult>, private fetchImpl: typeof fetch = fetch, private now: () => number = Date.now, private evidence = new EvidenceDesk(), private file?: string) { this.restore(); }

  /** U-restart: the first round after a restart takes minutes. Models that passed r0's check within KEEP_LISTED_MS are
   *  listed at once with the time of that check; the round then keeps or drops each. Listing only: every device still
   *  runs its own full check before it sends. */
  private restore(): void {
    if (!this.file) return;
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const s of Array.isArray(saved) ? saved : []) {
        const age = this.now() - Date.parse(s?.info?.checkedAt);
        if (!(age >= 0 && age < KEEP_LISTED_MS) || typeof s.info.id !== 'string' || !s.info.id.startsWith(CHUTES_PREFIX) || !UUID.test(String(s.chute))) continue;
        this.available.push({ ...s.info, name: nameFromWeights(s.info.weights) ?? s.info.name });
        this.chute.set(s.info.id, s.chute);
        this.restored.add(s.info.id);
      }
    } catch { /* first start, or unreadable: the round fills the list */ }
  }
  /** U-chutespinwatch: VM images the provider runs that r0 has not pinned (reviewed) yet, by register prefixes. */
  readonly unknownImages = new Map<string, { mrtd: string; rtmr3: string; firstSeen: string; lastSeen: string; models: string[] }>();

  private sawUnknownImage(model: string, img: { mrtd: string; rtmr3: string }): void {
    const key = `${img.mrtd} ${img.rtmr3}`, at = new Date(this.now()).toISOString();
    const was = this.unknownImages.get(key);
    const models = [...new Set([...(was?.models ?? []), model.slice(0, 80)])].slice(-20);
    this.unknownImages.set(key, { ...img, firstSeen: was?.firstSeen ?? at, lastSeen: at, models });
    log({ event: 'chutes_unknown_image', model: model.slice(0, 80), count: models.length }); // the measurements go to the file below, not the log
    if (!this.file) return;
    try {
      fs.writeFileSync(this.file + '.unknown-images.tmp', JSON.stringify([...this.unknownImages.values()], null, 1), { mode: 0o600 });
      fs.renameSync(this.file + '.unknown-images.tmp', this.file + '.unknown-images.json');
    } catch { /* a note for the operator only */ }
  }

  private save(): void {
    if (!this.file) return;
    try {
      fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.available.map((info) => ({ info, chute: this.chute.get(info.id) }))), { mode: 0o600 });
      fs.renameSync(this.file + '.tmp', this.file);
    } catch { /* the list only starts empty next time */ }
  }

  /** Reads the public catalog and checks each candidate as the browser would (one after another: the provider
   *  rate-limits evidence). Models appear as they pass and disappear when they stop passing. */
  async refresh(): Promise<void> {
    let data: any;
    try {
      const r = await this.fetchImpl(`${CHUTES_LLM}/v1/models`, { signal: AbortSignal.timeout(30_000) });
      data = r.ok ? ((await r.json()) as any)?.data : undefined;
    } catch { /* below */ }
    // U-delist: a catalog that could not be read says nothing about the models. They stay, but not without end.
    if (!Array.isArray(data) || !data.length) { log({ event: 'chutes_catalog_failed' }); this.expire(); this.save(); return; }
    const cands = data.filter((m) => !chutesCandidate(m));
    for (const m of data) { const why = chutesCandidate(m); if (why && m?.confidential_compute) log({ event: 'chutes_skip', model: String(m.id).slice(0, 80), reason: why }); }
    const keep: ModelInfo[] = [];
    // A fetch that failed (not a check that failed) gets a second try after the others: one network hiccup must not
    // take a healthy model off the list until the next round.
    const queue = cands.map((m) => ({ m, last: false }));
    for (let q = queue.shift(); q; q = queue.shift()) {
      const { m, last } = q;
      const info: ModelInfo = {
        id: CHUTES_PREFIX + m.id, name: nameFromWeights(m.hugging_face_id) ?? nameFromWeights(m.id) ?? String(m.id), provider: CHUTES_PROVIDER,
        credits: chutesCredits(m), context: Number(m.context_length) || 32768, maxOutput: Math.min(Number(m.max_output_length) || 4096, 8192),
        weights: m.hugging_face_id ?? String(m.id).replace(/-TEE$/, ''), e2ee: 'chutes-v1',
        images: Array.isArray(m.input_modalities) && m.input_modalities.includes('image'), family: FAMILY[String(m.id).split('/')[0]] ?? String(m.id).split('/')[0],
      };
      const listed = this.restored.delete(info.id) && this.available.find((x) => x.id === info.id);
      const sameChute = this.chute.get(info.id) === m.chute_id;
      this.chute.set(info.id, m.chute_id);
      if (listed && listed.checkedAt && sameChute && this.now() - Date.parse(listed.checkedAt) < RECHECK_AFTER_MS) { keep.push(listed); continue; }
      try {
        const nonce = newNonce();
        const rep = (await askAgain(() => this.report(info.id, nonce, { batch: true })))!;
        // The provider's limit is not a failed check: the model stays as it was until the next round.
        if (retryAfterOf(rep)) { const was = this.available.find((x) => x.id === info.id); if (was) keep.push(was); log({ event: 'chutes_check', model: info.id.slice(0, 80), reason: 'limited' }); continue; }
        if (rep.status !== 200 && !last) { queue.push({ m, last: true }); log({ event: 'chutes_check', model: info.id.slice(0, 80), reason: 'retry', status: rep.status }); continue; }
        // Two failed fetches (network, 5xx, no instance) say nothing about the enclave: the model stays as it was,
        // bounded by expire() below; only a report that does not pass takes it off at once.
        if (rep.status !== 200) { const was = this.available.find((x) => x.id === info.id); if (was) keep.push(was); log({ event: 'chutes_check', model: info.id.slice(0, 80), reason: 'unreachable', status: rep.status }); continue; }
        const v = await this.verify(rep.body, nonce, info.id);
        if (v && chutesListable(v)) { keep.push({ ...info, checkedAt: new Date(this.now()).toISOString() }); this.available = [...this.available.filter((x) => x.id !== info.id), keep.at(-1)!]; }
        else {
          this.available = this.available.filter((x) => x.id !== info.id); log({ event: 'chutes_check', model: info.id.slice(0, 80), reason: v?.state ?? 'unreachable', status: rep.status });
          const img = unknownChutesImage(v);
          if (img) this.sawUnknownImage(info.id, img);
        }
      } catch { /* keep the previous state for this model */ }
    }
    this.available = this.available.filter((x) => cands.some((m: any) => CHUTES_PREFIX + m.id === x.id));
    this.expire();
    this.save();
    log({ event: 'chutes_models', count: this.available.length });
  }
  /** Drops models whose last passed check is older than KEEP_UNCHECKED_MS (rounds that could not check them). */
  private expire(): void { this.available = this.available.filter((x) => this.now() - Date.parse(x.checkedAt ?? '') < KEEP_UNCHECKED_MS); }
  models() { return this.available; }

  /** Up to 5 instances with their keys and single-use invocation tokens (valid about 60 s); cached 45 s. */
  async instances(chuteId: string, fresh = false): Promise<ChutesInstance[]> {
    const c = this.inst.get(chuteId);
    if (!fresh && c && this.now() - c.at < 45_000 && c.list.some((i) => i.nonces.length)) return c.list;
    const r = await this.fetchImpl(`${CHUTES_API}/e2e/instances/${chuteId}`, { headers: { authorization: `Bearer ${this.apiKey}` }, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) { log({ event: 'chutes_instances', status: r.status }); return []; }
    const j: any = await r.json();
    const list: ChutesInstance[] = (Array.isArray(j?.instances) ? j.instances : []).filter((i: any) => UUID.test(String(i?.instance_id)) && typeof i?.e2e_pubkey === 'string')
      .map((i: any) => ({ instance_id: i.instance_id, e2e_pubkey: i.e2e_pubkey, config_id: typeof i.config_id === 'string' ? i.config_id : undefined, version: i.version, nonces: Array.isArray(i.nonces) ? i.nonces.filter((n: unknown) => typeof n === 'string' && CHUTES_TOKEN.test(n as string)) : [] }));
    this.inst.set(chuteId, { at: this.now(), list });
    const exp = this.now() + Math.max(5, Math.min(Number(j?.nonce_expires_in) || 60, 300) - 5) * 1000;
    for (const i of list) this.held.set(i.instance_id, { exp, nonces: [...i.nonces] });
    for (const [k, v] of this.held) if (v.exp <= this.now()) this.held.delete(k);
    return list;
  }

  /** Evidence of one instance (chosen at random) with its key, for the browser to check and encrypt to. */
  async report(model: string, nonce: string, o: { batch?: boolean } = {}) {
    const chuteId = this.chute.get(model);
    if (!chuteId) return { status: 404, contentType: 'application/json', body: json({ error: 'unknown model' }) };
    return fetchChutesEvidence(this.fetchImpl, chuteId, model, nonce, { apiKey: this.apiKey, batch: o.batch, desk: this.evidence, choose: async (ids, n) => {
      // The first of a shared fetch reads a fresh list; the others use it while it still has tokens.
      const list = (await this.instances(chuteId, n === 0).catch(() => [] as ChutesInstance[])).filter((i) => ids.includes(i.instance_id) && i.nonces.length);
      return list.length ? list[Math.floor(Math.random() * list.length)] : undefined;
    } });
  }

  private takeHeld(instanceId: string): string | undefined {
    const h = this.held.get(instanceId);
    if (!h || h.exp <= this.now()) return undefined;
    const t = h.nonces.shift();
    for (const c of this.inst.values()) for (const i of c.list) if (i.instance_id === instanceId) i.nonces = i.nonces.filter((x) => x !== t);
    return t;
  }

  /** A single-use token for this exact instance: one still held, else up to 8 fresh lists (each a random 5). */
  private async token(chuteId: string, instanceId: string): Promise<string | undefined> {
    const t = this.takeHeld(instanceId);
    if (t) return t;
    for (let k = 0; k < 8; k++) {
      await this.instances(chuteId, true).catch(() => []);
      const u = this.takeHeld(instanceId);
      if (u) return u;
    }
    return undefined;
  }

  async chat(model: string, headers: Record<string, string>, body: Uint8Array): Promise<UpstreamStream> {
    const chuteId = this.chute.get(model);
    const instanceId = headers['x-r0-chutes-instance'] ?? '';
    const fail = (status: number, o: unknown): UpstreamStream => ({ status, contentType: 'application/json', stream: (async function* () { yield json(o); })() });
    if (!chuteId || !UUID.test(instanceId)) return fail(400, { error: 'unknown model or instance' });
    const token = await this.token(chuteId, instanceId);
    // The provider hands out a few random instances at a time; if the checked one is no longer among them, the app
    // checks the model again (a new instance, a new key) and nothing was sent.
    if (!token) return fail(410, { error: 'the checked instance is not available any more; check the model again', code: 'chutes-instance-gone' });
    const r = await this.fetchImpl(`${CHUTES_API}/e2e/invoke`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/octet-stream', 'x-chute-id': chuteId, 'x-instance-id': instanceId, 'x-e2e-nonce': token, 'x-e2e-stream': 'true', 'x-e2e-path': '/v1/chat/completions' },
      body: body as any,
      signal: AbortSignal.timeout(300_000),
    });
    const reader = r.body?.getReader();
    async function* gen() { if (!reader) return; try { for (;;) { const { value, done } = await reader.read(); if (done) return; if (value) yield value; } } finally { reader.cancel().catch(() => {}); } } // left early (Stop): the provider is told
    return { status: r.status, contentType: r.headers.get('content-type') ?? 'text/event-stream', stream: gen() };
  }
}
