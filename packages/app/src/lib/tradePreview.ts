// MAIN-test (1): the owner's preview of swaps on Base mainnet, for one device, before TRADE GO. The gateway publishes
// only the SHA-256 of a random preview token (config `tradePreview`, from .secrets/trade-preview.env); the owner opens
// app.r0.computer/#/trade-preview/<token> once on their phone. The token stays in this browser (never sent to r0: the
// part after # does not leave the device), and while its hash matches the config, this device gets the mainnet trade
// card. Everyone else still sees the test network. #/trade-preview/off removes it; removing the token from the server
// ends every preview at the next config load. It changes only what the app offers: the user still signs every trade
// in their own wallet, and every check of the card (including the second check through the wallet) still applies.
import { sha256 } from '@noble/hashes/sha2.js';
import type { Config } from './api.ts';

export const KEY = 'r0-trade-preview';
const NOTE = 'r0-trade-preview-note';
// FIX-previewlink: any #/trade-preview link is taken, also a cut-off or mangled one (then: "unknown")
const LINK = /^#\/trade-preview(?:\/(.*))?$/;
const TOKEN = /^[A-Za-z0-9_-]{20,100}$/;
type Taken = 'stored' | 'removed' | 'unknown';

const hex = (s: string) => [...sha256(new TextEncoder().encode(s))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Reads a preview link from the address once (stores or removes the token), then takes it out of the address bar so
 *  it is not left in the history or a screenshot. Returns what happened; the app says it in one line (previewNote). */
export function takePreviewLink(loc: { hash: string } = location, store: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage, clear = () => history.replaceState(null, '', location.pathname + location.search + '#/'), notes: Pick<Storage, 'setItem'> | undefined = globalThis.sessionStorage): Taken | undefined {
  const m = LINK.exec(loc.hash);
  if (!m) return undefined;
  let v = m[1] ?? '';
  try { v = decodeURIComponent(v); } catch { /* keep as is */ }
  v = v.trim();
  const what: Taken = v === 'off' ? 'removed' : TOKEN.test(v) ? 'stored' : 'unknown';
  try { if (what === 'stored') store.setItem(KEY, v); else if (what === 'removed') store.removeItem(KEY); } catch { /* storage blocked: no preview */ }
  try { notes?.setItem(NOTE, what); } catch { /* ignore */ }
  try { clear(); } catch { /* ignore */ }
  return what;
}

/** FIX-previewlink: another tab of this browser took a link (the storage event): this tab notes it and reloads, so a
 *  tab opened before the link does not keep offering the test network. */
export function onOtherTab(e: { key: string | null; newValue: string | null }, notes: Pick<Storage, 'setItem'> | undefined = globalThis.sessionStorage): boolean {
  if (e.key !== KEY) return false;
  try { notes?.setItem(NOTE, e.newValue ? 'stored' : 'removed'); } catch { /* ignore */ }
  return true;
}

export const PREVIEW_ON = 'Owner preview is on: swaps use Base mainnet and real funds.';
export const PREVIEW_OFF = 'Owner preview is off: swaps use the test network.';
export const PREVIEW_UNKNOWN = 'This preview link is unknown or no longer valid. Swaps stay on the test network.';
/** The one line to show after a link was taken (once; undefined otherwise), judged against the config in use. */
export function previewNote(c: Config, notes: Pick<Storage, 'getItem' | 'removeItem'> | undefined = globalThis.sessionStorage, store?: Pick<Storage, 'getItem'>): string | undefined {
  let what: string | null = null;
  try { what = notes?.getItem(NOTE) ?? null; notes?.removeItem(NOTE); } catch { /* ignore */ }
  if (what === 'removed') return PREVIEW_OFF;
  if (what === 'unknown') return PREVIEW_UNKNOWN;
  if (what === 'stored') return c.tradePreviewOn || (c.tradePreview && withPreview(c, store ?? globalThis.localStorage).tradePreviewOn) ? PREVIEW_ON : PREVIEW_UNKNOWN;
  return undefined;
}

const memo = new WeakMap<Config, Config>();
/** The config as this device sees it: with the preview on, `tradeMainnet` and `tradePreviewOn` are set. Same object
 *  in, same object out (callers compare configs by identity). */
export function withPreview(c: Config, store: Pick<Storage, 'getItem'> = localStorage): Config {
  if (c.tradeMainnet || !c.tradePreview) return c;
  let t: string | null = null;
  try { t = store.getItem(KEY); } catch { /* blocked */ }
  if (!t || !/^[0-9a-f]{64}$/.test(c.tradePreview) || hex(t) !== c.tradePreview) return c;
  let x = memo.get(c);
  if (!x) { x = { ...c, tradeMainnet: true, tradePreviewOn: true }; memo.set(c, x); }
  return x;
}
