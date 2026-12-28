// r0 gateway: routes. No route reads, logs or stores message content.
import { isEnclaveRelay } from './enclaveRelay.ts';
import { BusyBoard, busyText } from './providerBusy.ts';
import * as fs from 'node:fs';
import { pickDefault } from './defaultModel.ts';
import type { ShieldedService } from './shielded.ts';
import type { SeenSignatures } from './sigSeen.ts';
import type { OwnTests } from './ownTests.ts';
import { handleTickets } from './shieldedTickets.ts';
import { codeRoute, type CodeBook } from './creditCodes.ts';
import { TRIAL_MAX_OUTPUT } from '../../attest/src/shieldedTrial.ts';
import { NRAS_KEY_REQUIRED, NRAS_KEY_REJECTED, NRAS_KID } from '../../attest/src/nvidia.ts';
import type { Handler, Req, Res } from './types.ts';
import { json } from './types.ts';
import type { Upstream } from './upstream/types.ts';
import { SpendKeys, type CreditIssuer } from './credits.ts';
import { serializeKeyConfigList, KEM_X25519, PFS_CHUNKED_RES, type ServerKey } from '../../attest/src/ohttp.ts';
import { freeKey, RateLimiter, Gate } from './ratelimit.ts';
export { freeKey } from './ratelimit.ts';
import { serializeExtKeyConfigList, EXT_KEYS_TYPE } from '../../attest/src/ohttpExt.ts';
import { handleOhttp, handleOhttpPlain, gatewayKeys, OHTTP_KEY_PROBLEM, PfsKeyError } from './ohttpLayer.ts';
import { log } from './log.ts';
import { b64urlDecode, b64url, bytesToHex, hexToBytes, b64encode } from '../../attest/src/bytes.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { gzipSync, gunzipSync } from 'node:zlib';
import { pccsFetcher } from '../../attest/src/dcap.ts';
import { KDS_PATH } from '../../attest/src/dstackSnp.ts';
import { kdsFetcher, type KdsFetcher } from './amdKds.ts';
import { v1Fallback, v1Routes } from './v1Api.ts';
import { creditsFor } from '../../attest/src/client.ts';
/** Review 127: plain OHTTP answers held in memory at once, at most. */
const PLAIN_CONCURRENCY = 8;

export interface AppDeps {
  upstream: Upstream;
  /** AMD key service files (shared cache with the gateway's own checks). */
  amdKds?: KdsFetcher;
  issuer: CreditIssuer;
  /** U-codes: credit codes made by the owner (tools/make-code.sh) */ codes?: CodeBook;
  /** MAIN2-b: other keys whose credits spend on answers (mainnet credits once the gate is open). */ spendKeys?: () => CreditIssuer[];
  gatewayKey?: ServerKey & { pq?: ServerKey };
  /** Rotating keys (keyRing.ts). When set, it replaces gatewayKey for what is offered and accepted. */
  keyRing?: { current(): ServerKey[]; accepted(): ServerKey[]; info(): { id: number; kem: string; notBefore: string; currentUntil: string; expires: string }[] };
  freeCreditsPerDay: number;
  /** SEC-self: free credits for everyone together per UTC day (the per-address limit alone has no ceiling: many
   *  addresses, many credits). Default FREE_TOTAL_PER_DAY. */
  freeTotalPerDay?: number;
  /** SA-restart: file that keeps today's free total across restarts ({day, n} only). */
  freeTotalFile?: string;
  /** FREE-day (owner, 2026-12-26): until `until` (ms since 1970), each address may take `grants` grants of
   *  freeCreditsPerDay a day and everyone together `total`; from `until` on the usual limits hold again, without a
   *  restart. The IPv6 /64 rule and the lost-answer rule are unchanged. */
  freeBoost?: { until: number; grants: number; total: number };
  relayLimitPerMin: number;
  /** Requests per IP per minute on /gateway (third-party relays send many users from one IP). Default 1200. */
  gatewayLimitPerMin?: number;
  /** PHALA-relay: the enclave relay sends x-r0-relay-token; with this hash it gets its own limit (all its users together)
   *  instead of the limit per IP address, which would slow everyone down. */
  enclaveRelay?: { tokenSha256?: string; limitPerMin: number };
  writeLimitPerMin?: number;
  /** Upstream attestation fetches across all clients: per minute (default 600) and at once (default 24). */
  attestPerMin?: number; attestConcurrent?: number;
  /** Intel collateral for a quote (default: the public PCCS cache). Injected in tests. */
  getCollateral?: (quote: Uint8Array) => Promise<unknown>;
  maxBody: number;
  fetchImpl?: typeof fetch;
  extraRoutes?: Record<string, Handler>;  // "METHOD /path" -> handler (payments, receipts, registry)
  publicConfig?: () => Record<string, unknown>;
  /** NVIDIA attestation service API key, read when needed (item 73). */
  nrasApiKey?: () => string | undefined;
  /** S1d: Shielded models (providers that read the text). Absent unless switched on (shielded.ts). */
  shielded?: ShieldedService;
  /** U-receiptkey: enclave signatures fetched from the provider, so receipts can only carry those (sigSeen.ts). */
  seenSignatures?: SeenSignatures;
  /** U-count: notes requests paid with operator-grant tokens, so their receipts count as r0's own tests. */
  ownTests?: OwnTests;
  /** NIGHT-1j: per-model provider failures (busy marks in /config); in memory when not given. */ busy?: BusyBoard;
}

export const E2EE_HEADERS = ['x-signing-algo', 'x-client-pub-key', 'x-model-pub-key', 'x-encryption-version', 'x-no-aliasing'];
import { NRAS_URL, NRAS_JWKS } from './fullCheck.ts';
export { NRAS_URL, NRAS_JWKS };

/** True when the body is a sequence of length-prefixed frames, each at least an AEAD tag long (EHBP). */
export function sealedFrames(b: Uint8Array): boolean {
  if (b.length < 20) return false;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 0;
  while (o < b.length) {
    if (o + 4 > b.length) return false;
    const n = v.getUint32(o);
    if (n < 16 || o + 4 + n > b.length) return false;
    o += 4 + n;
  }
  return true;
}

const NRAS_MAX = 400_000;
/** A Chutes e2e v1 request: at least KEM ciphertext + nonce + tag, and not text (sealed bytes are never valid UTF-8 JSON). */
export function sealedChutesBody(b: Uint8Array): boolean {
  if (b.length < 1088 + 12 + 16 + 1) return false;
  try { JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(b)); return false; } catch { /* not readable JSON */ }
  // A sealed body is uniformly random: refuse bodies that are mostly printable text.
  let printable = 0; for (let i = 0; i < 2048 && i < b.length; i++) if (b[i] >= 0x20 && b[i] < 0x7f) printable++;
  return printable < Math.min(b.length, 2048) * 0.6;
}
/** U5: answers of the attestation routes are public data (reports, Intel/AMD/NVIDIA files) and carry no secret, so
 *  compressing them inside the encrypted layer reveals nothing a compression side channel could use; a report shrinks
 *  3.5-6x (340-955 KB -> 96-163 KB), which is most of a phone's wait. Only when the client asks (accept-encoding). */
export const GZIP_ROUTES = new Set(['/attest/report', '/attest/provider', '/attest/collateral', '/attest/amd', '/attest/nras', '/attest/nras-jwks']);
export function gzipAttestation(req: Req, res: Res): Res {
  if (!GZIP_ROUTES.has(req.path) || res.stream || res.body === undefined || !/\bgzip\b/i.test(req.headers['accept-encoding'] ?? '')) return res;
  const bytes = res.body instanceof Uint8Array ? res.body : new TextEncoder().encode(typeof res.body === 'string' ? res.body : JSON.stringify(res.body));
  if (bytes.length < 1024) return res;
  return { ...res, headers: { ...(res.headers ?? {}), 'content-encoding': 'gzip' }, body: new Uint8Array(gzipSync(bytes, { level: 6 })) };
}

/** U-freeclaim: free claims already counted and signed, by the hash of their blinded requests. A device whose answer got
 *  lost sends the same ones again and is not counted twice: signing the same blinded request again gives the same credit,
 *  never a new one. Memory only, no address kept with it, at most a day and 5 answers each. */
export class AnsweredClaims {
  private m = new Map<string, { at: number; n: number }>();
  constructor(private max = 50_000, private keepMs = 24 * 3600_000, private tries = 5) {}
  again(id: string, now = Date.now()): boolean {
    const e = this.m.get(id);
    return !!e && now - e.at < this.keepMs && ++e.n <= this.tries;
  }
  add(id: string, now = Date.now()): void {
    if (this.m.has(id)) return;
    for (const [k, e] of this.m) { if (this.m.size < this.max && now - e.at < this.keepMs) break; this.m.delete(k); } // oldest first
    this.m.set(id, { at: now, n: 0 });
  }
}

/** U-identity-a: the deploy repositories whose files the gateway fetches (the one NEAR's measured compose-manager names). */
/** U-codes (3): the same sentence in the app, the API and the SDKs. */
/** SEC-self: about five times the busiest day so far (2,240 free credits on 2026-12-21). */
export const FREE_TOTAL_PER_DAY = 10_000;
export const FREE_ALL_USED_UP = "Today's free credits for everyone are used up. They reset at 00:00 UTC. You can also use a code or buy credits.";
/** SEC-self: free credits signed today for everyone together. SA-restart: with `file`, the day's total survives a
 *  gateway restart (it holds only {day, n}, no address); without it a restart started the day again, so every deploy
 *  refilled the ceiling. An unreadable file counts as nothing signed yet (the per-address limit still holds). */
export class FreeTotal {
  private day = ''; private n = 0;
  /** FREE-day: `maxOf` may be a function of the time (a ceiling raised until a set time). */
  constructor(private maxOf: number | ((now: number) => number), private now = () => Date.now(), private file?: string) {
    if (file) try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (typeof j?.day === 'string' && Number.isSafeInteger(j?.n) && j.n >= 0) { this.day = j.day; this.n = j.n; } } catch { /* none yet */ }
  }
  private roll() { const d = new Date(this.now()).toISOString().slice(0, 10); if (d !== this.day) { this.day = d; this.n = 0; } }
  private save() { if (!this.file) return; try { fs.writeFileSync(this.file + '.tmp', JSON.stringify({ day: this.day, n: this.n }), { mode: 0o600 }); fs.renameSync(this.file + '.tmp', this.file); } catch { /* the in-memory count still holds */ } }
  private get max(): number { return typeof this.maxOf === 'function' ? this.maxOf(this.now()) : this.maxOf; }
  take(k: number): boolean { this.roll(); if (this.n + k > this.max) return false; this.n += k; this.save(); return true; }
  give(k: number) { this.roll(); this.n = Math.max(0, this.n - k); this.save(); }
  get used() { this.roll(); return this.n; }
}
// SA-sharedip: counted per network address, which phone networks, offices and VPNs share; a first-time visitor can be
// refused although this device never had any, so the text says why.
export const SHARED_ADDRESS = 'They are counted per network address, and phone networks, offices and VPNs often share one, so someone else on yours may have taken them.';
export const FREE_USED_UP = `Today's free credits are used up. ${SHARED_ADDRESS} They reset at 00:00 UTC. You can also use a code or buy credits.`;
/** SA-memsoak: compose files kept in memory: each at most 512 KB (base64), 16 MB together. */
export const COMPOSE_KEEP_MAX = 700_000, COMPOSE_KEEP_TOTAL = 16_000_000;
export const COMPOSE_REPOS = new Set(['nearai/cvm-compose-files']);

export function createApp(d: AppDeps) {
  const boostOn = (now = Date.now()) => !!d.freeBoost && now < d.freeBoost.until;
  const free = new RateLimiter(() => d.freeCreditsPerDay * (boostOn() ? d.freeBoost!.grants : 1), 24 * 3600 * 1000);
  const freeAll = new FreeTotal((now) => (boostOn(now) ? d.freeBoost!.total : d.freeTotalPerDay ?? FREE_TOTAL_PER_DAY), undefined, d.freeTotalFile);
  const answered = new AnsweredClaims();
  const provBusy = d.busy ?? new BusyBoard();
  const relayLimit = new RateLimiter(d.relayLimitPerMin, 60 * 1000);
  const gatewayLimit = new RateLimiter(d.gatewayLimitPerMin ?? 1200, 60 * 1000);
  const enclaveLimit = new RateLimiter(d.enclaveRelay?.limitPerMin ?? 6000, 60 * 1000);
  // Direct (not relayed) writes that grow files on disk: receipts and witness cosignatures.
  const writeLimit = new RateLimiter(d.writeLimitPerMin ?? 30, 60 * 1000);
  const attest = new Gate(d.attestPerMin ?? 600, d.attestConcurrent ?? 24);
  const busy = () => json(503, { error: 'busy, try again in a minute' }, { 'retry-after': '30' });
  const fetchImpl = d.fetchImpl ?? fetch;
  const spend = new SpendKeys(d.issuer, d.spendKeys);
  const redeemCode = d.codes ? codeRoute(d.codes, d.issuer) : undefined;
  const amdKds = d.amdKds ?? kdsFetcher(fetchImpl);
  const composeCache = new Map<string, string>(); // U-identity-a: deployed compose files by repo@commit:path
  let composeBytes = 0;
  let jwksCache: { at: number; body: Uint8Array; kids: Set<string> } | undefined;
  const getCollateral = d.getCollateral ?? pccsFetcher();
  const collateralCache = new Map<string, { at: number; collateral: unknown }>();

  const offered = (): ServerKey[] => (d.keyRing ? d.keyRing.current() : gatewayKeys(d.gatewayKey!));
  const secs = (iso: string) => Math.floor(Date.parse(iso) / 1000);
  const extKeys = (): Uint8Array => {
    const info = d.keyRing!.info();
    return serializeExtKeyConfigList(offered().map((k) => {
      const i = info.find((x) => x.id === k.keyId);
      return { config: k.config, ...(i ? { notBefore: secs(i.notBefore), expiration: secs(i.expires) } : {}) };
    }));
  };

  const routes: Record<string, Handler> = {
    'GET /health': async () => json(200, { ok: true, mode: d.upstream.mode }),

    'GET /config': async () => json(200, {
      mode: d.upstream.mode,
      provider: d.upstream.name,
      models: provBusy.mark(d.upstream.models()), // NIGHT-1j: models whose provider keeps failing carry a busy mark
      ...(pickDefault(d.upstream.models().filter((x) => !provBusy.busy(x.id))) ? { defaultModel: pickDefault(d.upstream.models().filter((x) => !provBusy.busy(x.id))) } : {}), // U-speed; never a busy model
      audioModels: d.upstream.audioModels?.() ?? [],
      imageModels: d.upstream.imageModels?.() ?? [],
      providers: d.upstream.providers?.() ?? [{ id: d.upstream.name, name: d.upstream.name, status: d.upstream.mode, models: d.upstream.models().length }],
      issuerKey: d.issuer.publicKeyB64,
      gatewayKeyConfig: bytesToHex(offered().find((k) => (k.kemId ?? KEM_X25519) === KEM_X25519)?.config ?? offered()[0].config), // X25519, for app versions before the hybrid key
      gatewayKeyConfigs: bytesToHex(serializeKeyConfigList(offered().map((k) => k.config))), // RFC 9458 list, X-Wing first
      ...(d.keyRing ? { gatewayKeys: d.keyRing.info(), gatewayKeysExt: bytesToHex(extKeys()) } : {}), // ids and validity (not before / offered until / accepted until); item 85: the same in the standard binary form
      freeCreditsPerDay: d.freeCreditsPerDay,
      ...(d.shielded?.models().length ? { shielded: { models: d.shielded.models().map(({ id, name, provider, family, credits, creditsPer64k, context, maxOutput, reasoning, code, recommended, older }) => ({ id, name, provider, family, credits, creditsPer64k, context, maxOutput, ...(reasoning ? { reasoning } : {}), ...(code ? { code } : {}), ...(recommended ? { recommended } : {}), ...(older ? { older } : {}) })), invite: true, ...(d.shielded.tickets() ? { ticketKey: d.shielded.tickets()!.issuer.publicKeyB64 } : {}), ...(d.shielded.credits() ? { creditKey: d.shielded.credits()!.publicKeyB64 } : {}), ...(d.shielded.programsOpen() ? { programs: { ticketKey: d.shielded.programsOpen()!.publicKeyB64, tools: d.shielded.models().filter((m) => m.tools).map((m) => m.id) } } : {}), ...(d.shielded.sealInfo() ? { seal: d.shielded.sealInfo() } : {}), ...(d.shielded.trialOpen() ? { trial: { key: d.shielded.trialOpen()!.issuer.publicKeyB64, perDay: d.shielded.trialOpen()!.perDay, maxOutput: TRIAL_MAX_OUTPUT, models: d.shielded.models().filter((m) => d.shielded!.trialOpen()!.allows(m)).map((m) => m.id) } } : {}) } } : {}),
      ...(d.publicConfig?.() ?? {}),
    }, { 'cache-control': 'no-store' }),

    // Item 85: draft-schinazi-httpbis-ohttp-ext-key-config-00, lifetimes as NOT_BEFORE / EXPIRATION (accepted until).
    'GET /ohttp-keys-ext': async () => (d.keyRing ? { status: 200, headers: { 'content-type': EXT_KEYS_TYPE, 'cache-control': 'no-store' }, body: extKeys() } : json(404, { error: 'no key lifetimes in this mode' })),
    'GET /ohttp-keys': async () => ({ status: 200, headers: { 'content-type': 'application/ohttp-keys' }, body: serializeKeyConfigList(offered().map((k) => k.config)) }),

    // Free tier: blind-signs up to N token requests per IP per day. Only direct requests (IP needed for the limit).
    // The tokens are blinded, so spending them later (via the relay) cannot be linked to this IP.
    'POST /credits/free': async (r) => {
      if (r.via !== 'direct' || !r.ip) return json(400, { error: 'free credits must be requested directly' });
      let reqs: string[];
      try { reqs = JSON.parse(new TextDecoder().decode(r.body)).requests; } catch { return json(400, { error: 'bad json' }); }
      if (!Array.isArray(reqs) || reqs.length < 1 || reqs.length > d.freeCreditsPerDay) return json(400, { error: 'bad request count' });
      const claim = bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(reqs))));
      const who = freeKey(r.ip), again = answered.again(claim);
      if (!again && free.full(who)) return busy(); // SA-memsoak: too many addresses today; not this address's own count
      if (!again && !freeAll.take(reqs.length)) return json(429, { error: FREE_ALL_USED_UP, remaining: 0 });
      const left = again ? Math.max(0, free.remaining(who)) : free.hit(who, reqs.length);
      if (left < 0) { freeAll.give(reqs.length); return json(429, { error: FREE_USED_UP, remaining: free.remaining(who) }); }
      try {
        const resps = await d.issuer.issue(reqs.map(b64urlDecode));
        answered.add(claim);
        log({ event: 'credits_free', count: reqs.length });
        return json(200, { responses: resps.map(b64url), remaining: left });
      } catch { if (!again) { freeAll.give(reqs.length); free.give(who, reqs.length); } return json(400, { error: 'invalid token request' }); }
    },

    'GET /attest/report': async (r) => {
      const model = r.query.get('model') ?? '', nonce = (r.query.get('nonce') ?? '').toLowerCase();
      if (!d.upstream.models().some((m) => m.id === model) && !(d.upstream.audioModels?.() ?? []).some((m) => m.id === model) && !(d.upstream.imageModels?.() ?? []).some((m) => m.id === model)) return json(404, { error: 'unknown model' });
      if (!/^[0-9a-f]{64}$/.test(nonce)) return json(400, { error: 'nonce must be 32 bytes hex' });
      const rep = await attest.run(() => d.upstream.report(model, nonce, { batch: r.query.get('batch') === '1' }), () => undefined);
      if (!rep) return busy();
      log({ event: 'attest_report', model, status: rep.status });
      return { status: rep.status, headers: { 'content-type': rep.contentType, 'cache-control': 'no-store' }, body: rep.body };
    },

    // Public attestation of a provider (also one that answers nothing yet), so the app can show it checked live.
    'GET /attest/provider': async (r) => {
      const provider = r.query.get('provider') ?? '', nonce = (r.query.get('nonce') ?? '').toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(nonce)) return json(400, { error: 'nonce must be 32 bytes hex' });
      if (!d.upstream.providerReport) return json(404, { error: 'unknown provider' });
      let gated = true;
      const rep = await attest.run(() => d.upstream.providerReport!(provider, nonce).catch(() => undefined), () => { gated = false; return undefined; });
      if (!gated) return busy();
      if (!rep) return json(404, { error: 'unknown provider' });
      log({ event: 'attest_provider', provider: provider.slice(0, 20), status: rep.status });
      return { status: rep.status, headers: { 'content-type': rep.contentType, 'cache-control': 'no-store' }, body: rep.body };
    },

    // NVIDIA NRAS has no CORS; we forward GPU evidence. The browser verifies NVIDIA's signature itself.
    'POST /attest/nras': async (r) => {
      if (r.body.length > NRAS_MAX) return json(413, { error: 'too large' });
      return attest.run(async () => {
        // Item 73: NVIDIA's API key, when one is configured (secrets only, never logged or returned).
        const key = d.nrasApiKey?.();
        const headers: Record<string, string> = { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) };
        const up = await fetchImpl(NRAS_URL, { method: 'POST', headers, body: r.body as any }).catch(() => undefined);
        if (!up) return json(502, { error: 'GPU attestation service unreachable' });
        if (up.status === 401 || up.status === 403) {
          log({ event: 'nras_refused', status: up.status, reason: key ? 'key rejected' : 'no key' });
          return json(503, { error: key ? NRAS_KEY_REJECTED : NRAS_KEY_REQUIRED, code: key ? 'nras-key-rejected' : 'nras-key-required' });
        }
        return { status: up.status, headers: { 'content-type': 'application/json' }, body: new Uint8Array(await up.arrayBuffer()) };
      }, busy);
    },
    // Intel collateral for a TDX quote, so browsers never contact the PCCS themselves (it would see their IP).
    // Cached per platform: the PCK certificate chain inside the quote identifies the platform.
    // U-identity-a: a deployed compose file named in a NEAR enclave's signed deploy log, from the one repository NEAR's
    // measured compose deploys from. The device accepts it only when its SHA-256 equals the signed one, so this route
    // cannot make a file pass; it only saves the device a request to GitHub. Files at a commit never change: cached.
    'POST /attest/compose-file': async (r) => {
      if (r.body.length > 4000) return json(413, { error: 'too large' });
      let b: any;
      try { b = JSON.parse(new TextDecoder().decode(r.body)); } catch { return json(400, { error: 'bad json' }); }
      const repo = String(b?.repo ?? ''), commit = String(b?.commit ?? ''), file = String(b?.file ?? '');
      if (!COMPOSE_REPOS.has(repo)) return json(403, { error: 'not a deploy repository r0 reads' });
      if (!/^[0-9a-f]{40}$/.test(commit) || !/^[A-Za-z0-9_./-]{1,200}$/.test(file) || file.includes('..') || file.startsWith('/')) return json(400, { error: 'bad commit or path' });
      const key = `${repo}@${commit}:${file}`, hit = composeCache.get(key);
      if (hit) return json(200, { data: hit }, { 'cache-control': 'no-store' });
      return attest.run(async () => {
        let bytes: Uint8Array;
        try {
          const res = await fetchImpl(`https://raw.githubusercontent.com/${repo}/${commit}/${file}`, { signal: AbortSignal.timeout(20_000), redirect: 'error' });
          if (!res.ok) return json(res.status === 404 ? 404 : 502, { error: `GitHub answered ${res.status}` });
          bytes = new Uint8Array(await res.arrayBuffer());
        } catch { return json(502, { error: 'GitHub unreachable' }); }
        if (bytes.length > 2_000_000) return json(502, { error: 'file too large' });
        const data = b64url(bytes);
        // SA-memsoak: bounded by bytes too (64 files near 2 MB each were about 170 MB); a big file is served, not kept.
        if (data.length <= COMPOSE_KEEP_MAX) {
          composeBytes += data.length;
          while (composeCache.size >= 64 || composeBytes > COMPOSE_KEEP_TOTAL) { const [k, v] = composeCache.entries().next().value!; composeCache.delete(k); composeBytes -= v.length; }
          composeCache.set(key, data);
        }
        return json(200, { data }, { 'cache-control': 'no-store' });
      }, busy);
    },

    'POST /attest/collateral': async (r) => {
      if (r.body.length > 64_000) return json(413, { error: 'too large' });
      let hex: unknown;
      try { hex = JSON.parse(new TextDecoder().decode(r.body)).quote; } catch { return json(400, { error: 'bad json' }); }
      if (typeof hex !== 'string' || hex.length < 1000 || hex.length > 40_000 || !/^[0-9a-f]+$/i.test(hex) || hex.length % 2) return json(400, { error: 'quote must be hex' });
      const quote = hexToBytes(hex.toLowerCase());
      const pems = new TextDecoder('latin1').decode(quote).match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
      const key = bytesToHex(sha256(new TextEncoder().encode(pems.length ? pems.join('') : hex)));
      const hit = collateralCache.get(key);
      if (hit && Date.now() - hit.at < 3600_000) return json(200, { collateral: hit.collateral, cached: true }, { 'cache-control': 'no-store' });
      return attest.run(async () => {
        let collateral: unknown;
        try { collateral = await getCollateral(quote); } catch { return json(502, { error: 'Intel collateral service unreachable' }); }
        if (collateralCache.size > 256) collateralCache.clear();
        collateralCache.set(key, { at: Date.now(), collateral });
        return json(200, { collateral }, { 'cache-control': 'no-store' });
      }, busy);
    },
    // AMD key service files for AMD SEV-SNP model reports (the browser checks AMD's signatures itself).
    'GET /attest/amd': async (r) => {
      const path = r.query.get('path') ?? '';
      if (!KDS_PATH.test(path)) return json(400, { error: 'not an AMD key service path' });
      try { return json(200, { file: b64encode(await amdKds(path)) }, { 'cache-control': 'no-store' }); } catch { return json(502, { error: 'AMD key service unreachable' }); }
    },
    // U-nras: NVIDIA mints a new signing key every 20-30 minutes. Cache the set for 10 minutes, and refresh early (at
    // most every 5 s) when a client asks for a key id the cached set lacks. Clients verify every key against the
    // pinned NVIDIA CA certificate, so this cache only affects freshness, never trust.
    'GET /attest/nras-jwks': async (r) => {
      const kid = r.query.get('kid') ?? '';
      if (kid && !NRAS_KID.test(kid)) return json(400, { error: 'bad key id' });
      const now = Date.now();
      const stale = !jwksCache || now - jwksCache.at > 600_000 || (kid && !jwksCache.kids.has(kid) && now - jwksCache.at > 5_000);
      if (stale) {
        // U-nraskey: the key set is asked for with r0's NVIDIA key too (when one is set); a refusal with no usable
        // cached key is passed on as NVIDIA's refusal, so clients say "not checked yet" rather than a bad signature.
        const key = d.nrasApiKey?.();
        const up = await fetchImpl(NRAS_JWKS, key ? { headers: { authorization: `Bearer ${key}` } } : undefined).catch(() => undefined);
        const body = up?.ok ? new Uint8Array(await up.arrayBuffer()) : undefined;
        if (up && (up.status === 401 || up.status === 403) && (!jwksCache || (kid && !jwksCache.kids.has(kid)))) {
          log({ event: 'nras_refused', route: 'jwks', status: up.status, reason: key ? 'key rejected' : 'no key' });
          return json(503, { error: key ? NRAS_KEY_REJECTED : NRAS_KEY_REQUIRED, code: key ? 'nras-key-rejected' : 'nras-key-required' });
        }
        let kids: Set<string> | undefined;
        try { kids = new Set((JSON.parse(new TextDecoder().decode(body)).keys ?? []).map((k: any) => k?.kid)); } catch { kids = undefined; }
        if (body && kids) jwksCache = { at: now, body, kids };
        else if (!jwksCache) return json(502, { error: 'jwks unavailable' });
        if (kid && !jwksCache.kids.has(kid)) log({ event: 'nras_kid_unknown', reason: body && kids ? 'refreshed' : 'not refreshed' });
      }
      return { status: 200, headers: { 'content-type': 'application/json' }, body: jwksCache!.body };
    },

    // U-refund: a device whose request got no answer asks whether it arrived, naming one token of it by its id (hash of
    // the nonce). Relay only, so r0 sees no address. Ids are 256-bit hashes, so this tells nothing to anyone else.
    'POST /v1/credits/spent': async (r) => {
      if (r.via !== 'ohttp') return json(403, { error: 'only through the relay' });
      let id: unknown;
      try { id = JSON.parse(new TextDecoder().decode(r.body.subarray(0, 200))).id; } catch { /* below */ }
      if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) return json(400, { error: 'bad token id' });
      return json(200, { spent: d.issuer.isSpent(id) || !!d.shielded?.credits()?.isSpent(id) || !!d.shielded?.trial()?.issuer.isSpent(id) }); // S1f: ids are random hashes, so one answer serves both keys
    },

    // Chat: body is a NEAR E2EE v4 envelope encrypted to the attested enclave key; r0 cannot decrypt it.
    'POST /v1/chat': async (r) => {
      const model = r.headers['x-r0-model'] ?? '';
      const m = d.upstream.models().find((x) => x.id === model);
      if (!m) return json(404, { error: 'unknown model' });
      if (r.body.length > d.maxBody) return json(413, { error: 'message too large' });
      const e2eeHeaders: Record<string, string> = {};
      if (m.e2ee === 'ehbp') {
        // EHBP: the body must be well-formed sealed frames to a key of the right size, so plaintext cannot pass.
        const ek = r.headers['ehbp-encapsulated-key'] ?? '';
        if (!/^[0-9a-f]+$/.test(ek) || (ek.length !== 64 && ek.length !== 2240) || !sealedFrames(r.body)) return json(400, { error: 'request must be end-to-end encrypted' });
        e2eeHeaders['ehbp-encapsulated-key'] = ek;
        e2eeHeaders['x-r0-enclave-host'] = (r.headers['x-r0-enclave-host'] ?? '').toLowerCase();
        if (/^[1-9][0-9]{0,6}$/.test(r.headers['x-r0-max-output'] ?? '')) e2eeHeaders['x-r0-max-output'] = r.headers['x-r0-max-output'];
      } else if (m.e2ee === 'chutes-v1') {
        // P6c: ML-KEM ciphertext || nonce || sealed body to one checked instance. Anything readable is refused, so
        // plaintext can never pass through r0 by mistake.
        const inst = (r.headers['x-r0-chutes-instance'] ?? '').toLowerCase();
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(inst) || !sealedChutesBody(r.body)) return json(400, { error: 'request must be end-to-end encrypted' });
        e2eeHeaders['x-r0-chutes-instance'] = inst;
      } else {
        // Refuse anything that is not an encrypted envelope, so plaintext can never pass through r0 by mistake.
        let env: any;
        try { env = JSON.parse(new TextDecoder().decode(r.body)); } catch { return json(400, { error: 'bad envelope' }); }
        const keys = Object.keys(env ?? {}).sort().join(',');
        if (!(keys === 'encrypted_request,model,stream' || keys === 'encrypted_request,model') || env.model !== model || typeof env.encrypted_request !== 'string' || !/^[0-9a-f]+$/.test(env.encrypted_request))
          return json(400, { error: 'request must be end-to-end encrypted' });
        for (const h of E2EE_HEADERS) if (r.headers[h]) e2eeHeaders[h] = r.headers[h];
        if (e2eeHeaders['x-encryption-version'] !== '4') return json(400, { error: 'unsupported encryption version' });
      }
      const tokens = (r.headers['x-r0-credits'] ?? '').split(',').filter(Boolean);
      // U-websearch: the device says it asks for a web search (r0 cannot see it in the sealed body) and pays for it.
      const search = r.headers['x-r0-search'] === '1';
      if (search && !m.webSearch) return json(400, { error: 'web search is not available for this model right now' });
      if (search) e2eeHeaders['x-r0-search'] = '1';
      const base = creditsFor(m.credits, r.body.length, m.creditsPer64k), need = base + (search ? m.webSearch! : 0);
      if (tokens.length !== need) return json(402, { error: `this message needs ${need} credit(s)`, credits: need });
      const red = await spend.redeem(tokens);
      if (!red.ok) return json(402, { error: red.reason });
      if (d.ownTests?.isOperator(red.ids!)) d.ownTests.noteRequest(r.body);
      const t0 = Date.now();
      try {
        const up = await d.upstream.chat(model, e2eeHeaders, r.body);
        if (up.status >= 400) spend.release(red.ids!, red.key);
        log({ event: 'chat', model, status: up.status, credits: tokens.length });
        provBusy.note(model, up.status);
        // NIGHT-1j: the provider refused it as overloaded. Its own words ("retry with exponential backoff") are for
        // programs; the app gets a plain sentence, and 503 so it tries the same model at another provider if listed.
        if (up.status === 429) { void Promise.resolve(up.stream[Symbol.asyncIterator]().return?.()).catch(() => {}); return json(503, { error: busyText(m.name ?? model), code: 'provider_busy' }); }
        const ids = red.ids!;
        let bytes = 0, events = 0;
        const cap = Math.ceil(m.maxOutput * 1.25) + 64; // encrypted events ~ tokens; stop runaway outputs
        const counted = (async function* () {
          for await (const c of up.stream) {
            bytes += c.length;
            for (let i = 0; i < c.length - 5; i++) if (c[i] === 0x64 && c[i + 1] === 0x61 && c[i + 2] === 0x74 && c[i + 3] === 0x61 && c[i + 4] === 0x3a) events++; // "data:"
            if (events > cap || (m.e2ee === 'ehbp' && bytes > m.maxOutput * 600 + 65_536)) { log({ event: 'chat_cap', model }); return; }
            yield c;
          }
          if (search && up.status < 400 && up.searches?.() === 0) spend.release(ids.slice(base), red.key); // the model did not search: that part is good again
          log({ event: 'chat_done', model, ms: Date.now() - t0, bytes });
        })();
        const nonce = up.headers?.['ehbp-response-nonce'];
        return { status: up.status, headers: { 'content-type': up.contentType, ...(nonce && /^[0-9a-f]{64}$/.test(nonce) ? { 'ehbp-response-nonce': nonce } : {}) }, stream: counted };
      } catch (e: any) {
        spend.release(red.ids!, red.key);
        provBusy.note(model, 502);
        log({ event: 'chat_error', model, reason: String(e?.name ?? 'error').slice(0, 40) });
        return json(502, { error: 'provider unavailable, your credits were not used' });
      }
    },
    // S1d: Shielded models (shielded.ts); 404 while switched off.
    'POST /v1/shielded': async (r) => (d.shielded ? d.shielded.handle(r, d.maxBody) : json(404, { error: 'Shielded models are not switched on' })),
    // S1-seal (prepared, off): the forwarder's attestation document, for the device to check before it seals.
    'GET /v1/shielded/seal': async (r) => (d.shielded ? d.shielded.sealAttestation(r) : json(404, { error: 'Shielded models are not switched on' })),
    // S1d part 2: invite tickets (shieldedTickets.ts), relay only.
    // S1-trial: free trial tokens, direct only (IP counter), 404 unless the trial is switched on (shieldedTrial.ts).
    'POST /credits/shielded-trial': async (r) => (d.shielded?.trialOpen() ? d.shielded.trialOpen()!.issue(r) : json(404, { error: 'The free Shielded trial is not open.' })),
    'POST /credits/code': async (r) => (redeemCode ? redeemCode(r) : json(404, { error: 'codes are not used on this server' })),
    'POST /v1/shielded/tickets': async (r) => (d.shielded?.tickets() ? handleTickets(r, { ...d.shielded.tickets()!, program: () => d.shielded!.programsOpen() }) : json(404, { error: 'Shielded models are not switched on' })),
    // P6f: speech to text. The body is a multipart form sealed (EHBP) to the router key the browser just checked; r0
    // sees only its size and the random multipart boundary. Flat credits per request.
    'POST /v1/audio': async (r) => {
      const model = r.headers['x-r0-model'] ?? '';
      const m = (d.upstream.audioModels?.() ?? []).find((x) => x.id === model);
      if (!m || !d.upstream.audio) return json(404, { error: 'unknown model' });
      if (r.body.length > (m.task === 'speak' ? 65_536 : d.maxBody)) return json(413, { error: m.task === 'speak' ? 'text too long' : 'audio file too large' });
      const ek = r.headers['ehbp-encapsulated-key'] ?? '';
      if (!/^[0-9a-f]+$/.test(ek) || (ek.length !== 64 && ek.length !== 2240) || !sealedFrames(r.body)) return json(400, { error: 'request must be end-to-end encrypted' });
      const ctype = r.headers['x-r0-content-type'] ?? '';
      // P6h: text to speech sends sealed JSON; transcription a sealed multipart form with a random boundary.
      if (m.task === 'speak' ? ctype !== 'application/json' : !/^multipart\/form-data; boundary=[0-9A-Za-z_-]{16,70}$/.test(ctype)) return json(400, { error: 'bad content type' });
      const tokens = (r.headers['x-r0-credits'] ?? '').split(',').filter(Boolean);
      if (tokens.length !== m.credits) return json(402, { error: `this needs ${m.credits} credit(s)`, credits: m.credits });
      const red = await spend.redeem(tokens);
      if (!red.ok) return json(402, { error: red.reason });
      const t0 = Date.now();
      try {
        const up = await d.upstream.audio(model, { 'ehbp-encapsulated-key': ek, 'x-r0-enclave-host': (r.headers['x-r0-enclave-host'] ?? '').toLowerCase(), 'x-r0-content-type': ctype }, r.body);
        if (up.status >= 400) spend.release(red.ids!, red.key);
        log({ event: 'audio', model, status: up.status, credits: tokens.length, ms: Date.now() - t0 });
        const nonce = up.headers?.['ehbp-response-nonce'];
        return { status: up.status, headers: { 'content-type': up.contentType, ...(nonce && /^[0-9a-f]{64}$/.test(nonce) ? { 'ehbp-response-nonce': nonce } : {}) }, body: up.body };
      } catch (e: any) {
        spend.release(red.ids!, red.key);
        log({ event: 'audio_error', model, reason: String(e?.name ?? 'error').slice(0, 40) });
        return json(502, { error: 'provider unavailable, your credits were not used' });
      }
    },
    // P6g: image generation. The body is a NEAR E2EE v4 envelope (prompt, size) to the model key the browser just
    // checked; the reply is one sealed JSON object with the PNG. r0 sees sizes and timing only. Flat credits per image.
    'POST /v1/image': async (r) => {
      const model = r.headers['x-r0-model'] ?? '';
      const m = (d.upstream.imageModels?.() ?? []).find((x) => x.id === model);
      if (!m || !d.upstream.image) return json(404, { error: 'unknown model' });
      if (r.body.length > 65_536) return json(413, { error: 'prompt too long' });
      let env: any;
      try { env = JSON.parse(new TextDecoder().decode(r.body)); } catch { return json(400, { error: 'bad envelope' }); }
      const keys = Object.keys(env ?? {}).sort().join(',');
      if (!(keys === 'encrypted_request,model,stream' || keys === 'encrypted_request,model') || (keys.endsWith('stream') && env.stream !== false) || env.model !== model || typeof env.encrypted_request !== 'string' || !/^[0-9a-f]+$/.test(env.encrypted_request))
        return json(400, { error: 'request must be end-to-end encrypted' });
      // Forward a fresh copy of only the checked fields, so nothing readable can ride along (duplicate keys, extra text).
      const fwd = new TextEncoder().encode(JSON.stringify({ model, encrypted_request: env.encrypted_request }));
      const e2eeHeaders: Record<string, string> = {};
      for (const h of E2EE_HEADERS) if (r.headers[h]) e2eeHeaders[h] = r.headers[h];
      if (e2eeHeaders['x-encryption-version'] !== '4') return json(400, { error: 'unsupported encryption version' });
      const tokens = (r.headers['x-r0-credits'] ?? '').split(',').filter(Boolean);
      if (tokens.length !== m.credits) return json(402, { error: `this needs ${m.credits} credit(s)`, credits: m.credits });
      const red = await spend.redeem(tokens);
      if (!red.ok) return json(402, { error: red.reason });
      const t0 = Date.now();
      try {
        const up = await d.upstream.image(model, e2eeHeaders, fwd);
        if (up.status >= 400) spend.release(red.ids!, red.key);
        log({ event: 'image', model, status: up.status, credits: tokens.length, ms: Date.now() - t0, bytes: up.body.length });
        return { status: up.status, headers: { 'content-type': up.contentType }, body: up.body };
      } catch (e: any) {
        spend.release(red.ids!, red.key);
        log({ event: 'image_error', model, reason: String(e?.name ?? 'error').slice(0, 40) });
        return json(502, { error: e?.name === 'TooLarge' ? 'the image was too large, your credits were not used' : 'provider unavailable, your credits were not used' });
      }
    },
    // Enclave signature over hashes of the encrypted request/response (used in answer receipts).
    'GET /v1/signature': async (r) => {
      const id = r.query.get('id') ?? '', model = r.query.get('model') ?? '';
      if (!d.upstream.signature || !/^[\w.:-]{1,128}$/.test(id) || !d.upstream.models().some((x) => x.id === model)) return json(404, { error: 'not available' });
      const s = await d.upstream.signature(id, model);
      if (s.status === 200) d.seenSignatures?.note(s.body);
      return { status: s.status, headers: { 'content-type': s.contentType }, body: s.body };
    },
    ...(d.extraRoutes ?? {}),
  };
  Object.assign(routes, v1Routes(d.upstream, routes['POST /v1/chat']));

  async function inner(req: Req): Promise<Res> {
    const h = routes[`${req.method} ${req.path}`];
    if (!h) return v1Fallback(d.upstream, req, (k) => k in routes) ?? json(404, { error: 'not found' });
    // U5: GPU evidence may arrive gzipped (a phone uploads ~4x fewer bytes); bounded so a small body cannot expand without limit.
    if (req.path === '/attest/nras' && /^gzip$/i.test(req.headers['content-encoding'] ?? '')) {
      try { req = { ...req, body: new Uint8Array(gunzipSync(req.body, { maxOutputLength: NRAS_MAX })) }; } catch { return json(413, { error: 'bad or too large gzip body' }); }
    }
    return gzipAttestation(req, await h(req));
  }

  /** Item 125: message/ohttp-req (RFC 9458) is answered plain; anything else is the chunked draft, as before. */
  const isPlain = (req: Req) => String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() === 'message/ohttp-req';
  let plainInFlight = 0;
  async function ohttp(blob: Uint8Array, plain = false): Promise<Res> {
    try {
      const keys = d.keyRing ? d.keyRing.accepted() : gatewayKeys(d.gatewayKey!);
      if (blob.length >= 3 && !keys.some((k) => k.keyId === blob[0] && (k.kemId ?? KEM_X25519) === ((blob[1] << 8) | blob[2]))) {
        // RFC 9458 5.3: tell the client its key is unknown (expired), so it fetches the current keys and retries.
        return { status: 400, headers: { 'content-type': 'application/problem+json', 'cache-control': 'no-store' }, body: { type: OHTTP_KEY_PROBLEM, title: 'key identifier unknown', error: 'unknown or expired relay key: reload the configuration' } };
      }
      const innerNoFree = (r: Req) => r.path === '/credits/free' ? Promise.resolve(json(400, { error: 'free credits must be requested directly' })) : inner(r);
      if (plain) {
        // Review 127: a plain answer is held whole in memory (up to 8 MB, several copies), so only a few at a time.
        if (plainInFlight >= PLAIN_CONCURRENCY) return json(503, { error: 'busy: too many plain OHTTP requests; retry, or use chunked OHTTP' }, { 'retry-after': '2' });
        plainInFlight++;
        try { return { status: 200, headers: { 'content-type': 'message/ohttp-res', 'cache-control': 'no-store' }, body: await handleOhttpPlain(keys, blob, innerNoFree) }; } finally { plainInFlight--; }
      }
      const { stream, pfs } = await handleOhttp(keys, blob, innerNoFree);
      return { status: 200, headers: { 'content-type': pfs ? PFS_CHUNKED_RES : 'message/ohttp-chunked-res', 'cache-control': 'no-store' }, stream };
    } catch (e) {
      if (e instanceof PfsKeyError) return json(400, { error: 'malformed forward secrecy key (ohttp-pfs)' });
      return json(400, { error: 'could not decrypt request' });
    }
  }

  // Relay role: sees client IP, forwards only the opaque blob. Rate limits by IP. Never inspects content.
  async function relay(req: Req): Promise<Res> {
    if (req.ip && relayLimit.hit(req.ip) < 0) return json(429, { error: 'slow down' });
    if (req.body.length > d.maxBody + 4096) return json(413, { error: 'too large' });
    return ohttp(req.body, isPlain(req)); // in-process hop: the gateway function is called WITHOUT the IP
  }

  async function handle(req: Req): Promise<Res> {
    if (req.method === 'POST' && req.path === '/relay') return relay(req);
    if (req.method === 'POST' && req.path === '/gateway') { // for third-party relays: one IP carries many users
      const enclave = isEnclaveRelay(d.enclaveRelay?.tokenSha256, req.headers['x-r0-relay-token']);
      if (enclave ? enclaveLimit.hit('enclave-relay') < 0 : req.ip && gatewayLimit.hit(req.ip) < 0) return json(429, { error: 'slow down' });
      if (req.body.length > d.maxBody + 4096) return json(413, { error: 'too large' });
      return ohttp(req.body, isPlain(req));
    }
    if (req.method === 'POST' && (req.path === '/receipts' || req.path === '/keylog/cosign') && req.ip && writeLimit.hit(req.ip) < 0) return json(429, { error: 'slow down' });
    if (req.path.startsWith('/v1/') && req.ip && gatewayLimit.hit(req.ip) < 0) return json(429, { error: 'slow down' }, { 'retry-after': '30' });
    return inner(req);
  }

  return { handle, inner, routes };
}
