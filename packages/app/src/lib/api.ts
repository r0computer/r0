import { withPreview } from './tradePreview.ts';
import { activeRelay, ensureRelay, enclaveFetch } from './relayChoice.ts';
import { strictMode } from './strict.ts';
import type { OhttpClientOpts } from '../../../attest/src/client.ts';
import { plainNetError } from './netError.ts';

export interface Model { id: string; name: string; provider: string; credits: number; context: number; maxOutput: number; note?: string;
  /** Open weights id: models with equal weights at two providers can stand in for each other (failover). */ weights?: string;
  /** NEAR E2EE v4 (default) or EHBP (sealed bodies, hybrid post-quantum key). */ e2ee?: 'near-v4' | 'ehbp' | 'chutes-v1';
  /** Extra credits per started 64 KiB of request beyond the first (default 1). */ creditsPer64k?: number;
  /** U-websearch: extra credits for a message with web search. */ webSearch?: number;
  /** U-effort: the least thinking this model takes. */ quick?: 'none' | 'low';
  /** U-speed2: short thinking measured faster on this model, so the app asks for it by default (Settings, Short thinking). */ quickAuto?: boolean;
  /** Takes images as input. */ images?: boolean; /** U-inkling2: the provider marks it experimental. */ experimental?: boolean; /** Family for grouping (publisher). */ family?: string;
  /** NIGHT-1j: the last messages to this model all failed at its provider (since: hour of the first failure). */ busy?: { since: string; fails: number };
  /** S1-more (Shielded): takes a reasoning setting, is made for coding, is one of the 8 shown first. */ reasoning?: boolean; code?: boolean; recommended?: boolean; /** S1-all: an older generation or dated version, under "Older models" */ older?: boolean;
  /** When the gateway's own full attestation check last passed (the browser still checks before sending). */ checkedAt?: string; /** P3c: it passed only partly */ checkedPartly?: boolean }
export interface ProviderInfo { id: string; name: string; status: 'live' | 'demo' | 'attest-only'; models: number }
export interface ChainInfo { network: 'base' | 'base-sepolia' | 'anvil-fork' | 'none'; chainId: number; explorer?: string; registry?: string; anchor?: string; note: string }
export interface Config {
  mode: 'demo' | 'live'; provider: string; models: Model[]; issuerKey: string; gatewayKeyConfig: string; gatewayKeyConfigs?: string; gatewayKeys?: { id: number; kem: string; notBefore: string; currentUntil: string; expires: string }[]; /** item 85: application/ohttp-keys-ext-00, hex */ gatewayKeysExt?: string; freeCreditsPerDay: number;
  chain: ChainInfo; receiptSigner: string; receiptPqKeyId?: string; earKey?: string; checkpointKey?: string; packs: { id: string; credits: number; price: string; usd: number }[]; payTo: string; /** P4e: the gateway settles passkey-account payments */ smartPay?: boolean; /** P6f: speech-to-text models (not chat models) */ audioModels?: import('./transcribe.ts').AudioModel[]; /** P6g: image generation models */ imageModels?: import('./imagegen.ts').ImageModel[];
  paymentNetwork: string; creditUsd: number; maxUploadBytes: number; mainnet: boolean; /** W-trade: swaps on Base mainnet (off until TRADE GO) */ tradeMainnet?: boolean; /** W-suite B1: revoke approvals (off until TRADE GO) */ walletActions?: boolean; /** MAIN-test: SHA-256 (hex) of the owner's preview token, while a preview is open */ tradePreview?: string; /** set on this device only (lib/tradePreview.ts), never by the gateway */ tradePreviewOn?: boolean;
  /** M1: r0's remote MCP server for web assistants, when switched on. */ remoteMcp?: { url: string };
  /** PHALA-relay: the relay r0 deploys in an enclave at Phala Cloud, while offered (see lib/relayChoice.ts). */ enclaveRelay?: import('../../../attest/src/relayEnclave.ts').EnclaveRelayInfo;
  /** U-speed: the model a new chat starts with (fastest fully checked model measured); else the first listed. */ defaultModel?: string;
  providers?: ProviderInfo[];
  /** S1c: models at providers that read the text (no enclave). Absent until a provider key exists and the owner has
   *  confirmed Shielded mode; never mixed into `models`, which holds only models in attested hardware. */
  shielded?: { models: Model[]; invite?: boolean; /** S1-trial: the free trial, only when open */ trial?: { key: string; perDay: number; maxOutput: number; models: string[] }; /** S1d part 2: the invite-ticket issuer key (base64url SPKI) */ ticketKey?: string; /** S1f: the key of bought Shielded credits (base64url SPKI); Shielded accepts no other credits */ creditKey?: string; /** PHALA-shield: the sealed path through the forwarder enclave, with the builds r0 published (each in the key log) */ seal?: { compose: string[] } };
  /** MAIN2 (off): present only while real USDC purchases on Base are open */ main2?: { key: string; network: string; payTo: string; packs: { id: string; credits: number; price: string; usd: number }[]; buy: string; limits: { purchaseUsdMax?: number; walletUsdPerDay: number; totalUsdPerDay: number } };
}

// Web: same-origin '/api'. Capacitor build sets VITE_R0_API=https://app.r0.computer/api (bundled assets, remote gateway).
export const API: string = (import.meta.env.VITE_R0_API as string | undefined) || '/api';
let cfg: Config | undefined;

// NIGHT-2ag: the server's Date header seen when /config loaded; the clock check itself (deviceClock.ts) loads with a purchase.
export interface ClockRef { server: number; device: number; mono: number }
export let clockRef: ClockRef | undefined;

/** Called with the Date header of a fresh same-origin response; t0/t1 are Date.now() before the request and after it. */
export function noteServerDate(date: string | null | undefined, t0: number, t1: number, mono = performance.now()): void {
  const s = date ? Date.parse(date) : NaN;
  if (!Number.isFinite(s) || t1 < t0 || t1 - t0 > 10_000) return; // a slow answer says little about the time
  clockRef = { server: s + 500, device: (t0 + t1) / 2, mono: mono - (t1 - t0) / 2 }; // Date has whole seconds: take the middle of that second
}
export function forgetServerDate(): void { clockRef = undefined; }


async function fetchConfig(): Promise<Config> {
  const t0 = Date.now();
  const r = await (cfg ? publicGet('/config', { cache: 'no-store' }) : fetch(API + '/config', { cache: 'no-store', credentials: 'omit' })).catch((e) => { throw new Error(plainNetError(e)); });
  noteServerDate(r.headers.get('date'), t0, Date.now()); // NIGHT-2ag: how far off this device's clock is (null when not readable)
  if (!r.ok) throw new Error(`r0 is not answering right now (error ${r.status}). Try again in a minute.`);
  return r.json();
}
function keepConfig(n: Config): Config {
  cfg = n;
  try { localStorage.setItem('r0-config', JSON.stringify(cfg)); } catch { /* storage blocked */ } // non-secret, for offline shell
  return withPreview(n);
}
export async function loadConfig(force = false): Promise<Config> {
  if (cfg && !force) return withPreview(cfg);
  return keepConfig(await fetchConfig());
}
/** Self-audit 2026-12-22: the gateway re-checks provider catalogs every hour, but an open tab read /config once, so
 *  new verified models never showed and removed ones stayed in the picker until a reload. This takes only the model
 *  lists from a fresh /config; relay keys, issuer key, chain and the rest stay as checked (a rotated relay key is
 *  taken only through the key log check in ohttp()). Returns the same object when nothing changed. */
export async function refreshModels(): Promise<Config | undefined> {
  if (!cfg) return undefined;
  const n = await fetchConfig();
  const pick = (c: Config) => ({ models: c.models, audioModels: c.audioModels, imageModels: c.imageModels, providers: c.providers, shielded: c.shielded });
  const next = { ...cfg, ...pick(n), shielded: refreshedShielded(cfg.shielded, n.shielded) };
  if (!cfg || JSON.stringify(pick(next)) === JSON.stringify(pick(cfg))) return withPreview(cfg);
  const keys = (c: Config) => [c.shielded?.ticketKey, c.shielded?.creditKey, c.shielded?.trial?.key].join('|');
  if (keys(next) !== keys(cfg)) (await import('./keyLog.ts')).forgetKeyLog(); // keys new to this tab: the next key log check covers them
  return keepConfig(next);
}
/** SA-shieldrefresh: the Shielded lists follow the gateway too (the strict-ZDR list is re-read hourly; models leave
 *  it). Only the lists are taken: the ticket, credit and trial keys stay as this tab checked them. A tab that loaded
 *  while the gateway had no Shielded list yet (the first seconds after a restart) takes the whole block once, and its
 *  keys go through the key log check like on a fresh load. A fresh /config without the block (a restart, or the
 *  provider's list unreadable for a while) keeps the last list; the gateway refuses what it no longer serves. */
export function refreshedShielded(old: Config['shielded'], n: Config['shielded']): Config['shielded'] {
  if (!n) return old;
  if (!old) return n;
  const { trial: oldTrial, ...rest } = old;
  // the trial opens and closes by the owner's switch: follow it, but with the key this tab already has once it had one
  const trial = n.trial ? { ...n.trial, key: oldTrial?.key ?? n.trial.key } : undefined;
  return { ...rest, models: n.models, ...(trial ? { trial } : {}) };
}
export function cachedConfig(): Config | undefined {
  try { const c: Config | undefined = cfg ?? JSON.parse(localStorage.getItem('r0-config') ?? 'null') ?? undefined; return c && withPreview(c); } catch { return undefined; }
}
let rotation: Promise<Config> | undefined;
/** OHTTP options for this configuration. `retry: false` is for the key log check of a rotated key itself, which must
 *  not trigger another rotation. */
export function ohttp(c: Config, retry = true, viaR0 = false): OhttpClientOpts {
  // PHALA-relay: through the enclave relay when chosen; every request first waits for its check (cached 10 minutes).
  // `viaR0`: the check's own reads (key log, Base), which must not wait for the check they are part of.
  const enclave = !viaR0 && activeRelay(c) === 'enclave' ? c.enclaveRelay! : undefined;
  return {
    ...(enclave ? { beforeSend: async () => { await ensureRelay(c, strictMode()); }, fetchImpl: enclaveFetch() } : {}),
    relayUrl: enclave ? enclave.origin + '/api/relay' : API + '/relay', gatewayKeyConfig: c.gatewayKeyConfig, gatewayKeyConfigs: c.gatewayKeyConfigs, gatewayKeysExt: c.gatewayKeysExt, requireLifetimes: c.mode === 'live', requirePq: c.mode === 'live',
    // The gateway rotates its relay keys daily. A rejected key means this tab's configuration is old: reload it and
    // retry once, but only after the new key is found in r0's public key log (item 75). Otherwise a gateway could
    // reject the key to move one user onto a key of its own for that message.
    onKeyRejected: retry ? async () => {
      rotation ??= (async () => {
        // Review 80a: the new configuration is kept (and used by the rest of the app) only after it passed the check.
        const n = await fetchConfig();
        const { checkRotatedKey } = await import('./keyLog.ts');
        await checkRotatedKey(n, c);
        return keepConfig(n);
      })().finally(() => { rotation = undefined; });
      const n = await rotation;
      c.gatewayKeyConfig = n.gatewayKeyConfig; c.gatewayKeyConfigs = n.gatewayKeyConfigs; c.gatewayKeys = n.gatewayKeys; c.gatewayKeysExt = n.gatewayKeysExt;
      return n;
    } : undefined,
  };
}

/** PHALA-relay: a public read (status, registry, receipt lists, a fresh config) through the relay in use. Only the first
 *  /config of a page load goes straight to r0 (it names the relay). */
export async function publicGet(path: string, init: RequestInit = {}): Promise<Response> {
  const c = cfg;
  if (c && activeRelay(c) === 'enclave') {
    await ensureRelay(c, strictMode());
    return fetch(c.enclaveRelay!.origin + '/api' + path, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer' });
  }
  return fetch(API + path, { ...init, credentials: 'omit' });
}

/** Display name of a provider id ("near-ai" -> "NEAR AI"). */
export function providerName(c: Config | undefined, id: string | undefined): string {
  if (!id) return '';
  return c?.providers?.find((p) => p.id === id)?.name ?? ({ 'near-ai': 'NEAR AI', tinfoil: 'Tinfoil', 'r0-demo': 'Demo provider', 'r0-demo-b': 'Demo provider B' } as Record<string, string>)[id] ?? id;
}

/** "1 credit", "2 credits". */
export const nCredits = (n: number): string => `${n} credit${n === 1 ? '' : 's'}`;

/** U-speed: the model a new chat starts with: the gateway's choice when it is in `models`, else the first one. */
export function startModel<T extends { id: string }>(cfg: { defaultModel?: string }, models: T[]): T | undefined {
  return models.find((m) => m.id === cfg.defaultModel) ?? models[0];
}
