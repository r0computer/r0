// NIGHT-2f: a trade the wallet may have sent after r0's page was gone.
// On a phone the user confirms a trade in the wallet app; meanwhile the phone may close r0's page (it is in the
// background). The wallet still sends the trade, but r0 never hears of it. Back in r0, the user sees no result, types
// the same order again, and trades twice.
// So before r0 asks the wallet, it notes in the encrypted vault which account was asked, on which network, for what,
// and how many transactions the account had sent (the nonce, read from the network). The note goes away whenever the
// flow ends inside the page (done, declined, failed, stopped). If the page died instead, the note stays; the next trade
// card for that account reads the count again, and when the account has sent anything since, Buy waits until the user
// says they checked their wallet. Read-only: one eth_getTransactionCount per check, through the relay.
import type { TxRead } from './txWatch.ts';
import * as vault from './vault.ts';
import { localDateTime } from './localTime.ts';

/** kind: NIGHT-2ad, Send keeps the same note ('send'); absent means a trade. One note per account and network, so a
 *  send card also warns about a trade a dead page left, and the other way round. */
export type Asked = { account: string; chainId: number; nonce: number; what: string; at: string; kind?: 'send' };
type Store = { get(k: string): Promise<Asked | undefined>; put(k: string, v: Asked): Promise<void>; del(k: string): Promise<void> };
const vaultStore: Store = { get: (k) => vault.get<Asked>(k), put: (k, v) => vault.put(k, v), del: (k) => vault.del(k) };
let store: Store = vaultStore;
/** For tests. */
export function _useStore(s?: Store): void { store = s ?? vaultStore; }

/** Notes older than this are dropped without a check (the user has long seen the result in their wallet). */
export const ASKED_MAX_AGE_MS = 7 * 24 * 3600_000;
const keyOf = (account: string, chainId: number) => `r0-trade-asked:${chainId}:${account.toLowerCase()}`;

async function nonceOf(read: TxRead, account: string): Promise<number | undefined> {
  const [r] = await read([{ method: 'eth_getTransactionCount', params: [account, 'latest'] }]).catch(() => [] as { result?: unknown }[]);
  const v = r?.result;
  const n = typeof v === 'string' && /^0x[0-9a-f]+$/i.test(v) ? parseInt(v, 16) : typeof v === 'number' ? v : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

/** Called right before the wallet is asked. Without a count from the network nothing is noted (and nothing blocks). */
export async function noteAsked(read: TxRead, a: { account: string; chainId: number; what: string; kind?: 'send' }, now = Date.now()): Promise<void> {
  const nonce = await nonceOf(read, a.account);
  if (nonce === undefined) return;
  await store.put(keyOf(a.account, a.chainId), { account: a.account.toLowerCase(), chainId: a.chainId, nonce, what: a.what, at: new Date(now).toISOString(), ...(a.kind ? { kind: a.kind } : {}) }).catch(() => {});
}

/** After a step the page saw confirmed: the account's own transactions so far are known to r0. */
export async function bumpAsked(read: TxRead, account: string, chainId: number): Promise<void> {
  const k = keyOf(account, chainId);
  const old = await store.get(k).catch(() => undefined);
  const nonce = await nonceOf(read, account);
  if (old && nonce !== undefined && nonce > old.nonce) await store.put(k, { ...old, nonce }).catch(() => {});
}

/** The flow ended inside the page: r0 knows what happened. */
export function clearAsked(account: string, chainId: number): Promise<void> { return store.del(keyOf(account, chainId)).catch(() => {}); }

/** A note left by a page that died, when the account has sent a transaction since r0 asked. A note with no new
 *  transaction is dropped (the wallet did not send it). When the network cannot be read the note stays for next time. */
export async function askedSince(read: TxRead, account: string, chainId: number, now = Date.now()): Promise<Asked | undefined> {
  const k = keyOf(account, chainId);
  const a = await store.get(k).catch(() => undefined);
  if (!a) return undefined;
  if (!(now - Date.parse(a.at) < ASKED_MAX_AGE_MS)) { await clearAsked(account, chainId); return undefined; }
  const nonce = await nonceOf(read, account);
  if (nonce === undefined) return undefined;
  if (nonce > a.nonce) return a;
  await clearAsked(account, chainId);
  return undefined;
}

export function askedText(a: Asked, locale?: string): string {
  const when = localDateTime(a.at, { dateStyle: 'medium', timeStyle: 'short' }, locale);
  const [it, again] = a.kind === 'send' ? ['send', 'send again'] : ['trade', 'trade again'];
  return `On ${when} r0 asked your wallet for "${a.what}", and r0 was closed before the wallet answered. This account has sent a transaction since then, so that ${it} may have gone through. Check your wallet's activity list and your balance before you ${again}.`;
}
export const ASKED_OK = 'I checked my wallet';
