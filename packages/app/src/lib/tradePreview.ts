// MAIN-test (1): the owner's preview of swaps on Base mainnet, for one device, before TRADE GO. The gateway publishes
// only the SHA-256 of a random preview token (config `tradePreview`, from .secrets/trade-preview.env); the owner opens
// app.r0.computer/#/trade-preview/<token> once on their phone. The token stays in this browser (never sent to r0: the
// part after # does not leave the device), and while its hash matches the config, this device gets the mainnet trade
// card. Everyone else still sees the test network. #/trade-preview/off removes it; removing the token from the server
// ends every preview at the next config load. It changes only what the app offers: the user still signs every trade
// in their own wallet, and every check of the card (including the second check through the wallet) still applies.
import { sha256 } from '@noble/hashes/sha2.js';
import type { Config } from './api.ts';

const KEY = 'r0-trade-preview';
const LINK = /^#\/trade-preview\/([A-Za-z0-9_-]{20,100}|off)$/;

const hex = (s: string) => [...sha256(new TextEncoder().encode(s))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Reads a preview link from the address once (stores or removes the token), then takes it out of the address bar so
 *  it is not left in the history or a screenshot. Returns what happened. */
export function takePreviewLink(loc: { hash: string } = location, store: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage, clear = () => history.replaceState(null, '', location.pathname + location.search + '#/')): 'stored' | 'removed' | undefined {
  const m = LINK.exec(loc.hash);
  if (!m) return undefined;
  try { if (m[1] === 'off') store.removeItem(KEY); else store.setItem(KEY, m[1]); } catch { /* storage blocked: no preview */ }
  try { clear(); } catch { /* ignore */ }
  return m[1] === 'off' ? 'removed' : 'stored';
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
