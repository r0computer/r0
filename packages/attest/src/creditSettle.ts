// What happened to the credits of a request that failed. One set of rules for the app and the command line.
import type { OhttpClientOpts } from './client.ts';

/** `back`: surely not spent (never sent, refused, released by the gateway). `spent`: an answer had started. `ask`: nobody
 *  on this side knows (no answer, a connection lost before the answer's status, Stop), so the gateway is asked. */
export function creditsAfter(e: any): 'back' | 'spent' | 'ask' {
  if (e?.started) return 'spent';
  if (e?.notSent || (e?.status >= 400 && e.status !== 402)) return 'back';
  if (e?.status === 402 && /needs \d+ credit/.test(String(e?.message ?? ''))) return 'back'; // refused before any token was looked at
  return 'ask';
}
/** Wait before asking, so a request still on its way is not taken for lost. */
export const DOUBT_WAIT_MS = 15_000;
/** An authorization is valid for 5 minutes; after this long a purchase the gateway does not know was never settled. */
export const BUY_GIVE_UP_MS = 15 * 60_000;
/** After a refused purchase: is it over without a payment? On the first try a refusal before settlement is; later the
 *  same words can also mean "already used", so only after the authorization has long run out. Outages never end it. */
export function purchaseOver(status: number, why: string, first: boolean, at: number, now = Date.now()): boolean {
  if (status !== 400 && status !== 402) return false;
  return (first && (status === 400 || !/settlement/.test(why))) || now - at > BUY_GIVE_UP_MS;
}

/** Asks the gateway, through the relay, whether a token was spent. It is named by the hash of its nonce. */
export async function askSpent(o: OhttpClientOpts, token: string): Promise<boolean> {
  const [{ ohttpFetch, collect }, { spentId }] = await Promise.all([import('./client.ts'), import('./credits.ts')]);
  const r = await ohttpFetch(o, 'POST', '/v1/credits/spent', [['content-type', 'application/json']], new TextEncoder().encode(JSON.stringify({ id: spentId(token) })));
  const j = JSON.parse(new TextDecoder().decode(await collect(r.body)));
  if (r.status !== 200 || typeof j.spent !== 'boolean') throw new Error('no answer about these credits');
  return j.spent;
}
/** The tokens of one failed request that are still good. A request spends all of its tokens or none, so one is asked
 *  about; `each` when the gateway said that one of them had been used before. */
export async function unspentOf(o: OhttpClientOpts, tokens: string[], each = false): Promise<string[]> {
  if (!each) return (await askSpent(o, tokens[0])) ? [] : tokens;
  const back: string[] = [];
  for (const t of tokens) if (!(await askSpent(o, t))) back.push(t);
  return back;
}
