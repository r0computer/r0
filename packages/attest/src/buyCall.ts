// U-buyrelay: a purchase travels like a message, sealed to the gateway and through the relay, so the gateway sees the
// paying wallet but not the address the request came from. (Free credits still go directly: they are counted per address.)
import { ohttpFetch, collectBody, type OhttpClientOpts } from './client.ts';
import { enc, dec } from './bytes.ts';

/** Asks for the price of a pack, or with `payment` (the signed x402 header) sends the payment. Throws when no answer
 *  came from the gateway: the payment may or may not have arrived, so the caller keeps the purchase and asks again. */
/** `kind` 'shielded' (S1f): bought Shielded credits, signed with their own key. 'base' (MAIN2, off): real USDC on Base. */
export async function buyCall(o: OhttpClientOpts, pack: string, body: string, payment?: string, kind?: 'shielded' | 'base'): Promise<{ status: number; ok: boolean; paymentRequired?: string; json: any }> {
  const r = await ohttpFetch(o, 'POST', (kind === 'base' ? '/credits/base/buy?pack=' : '/credits/buy?pack=') + encodeURIComponent(pack) + (kind === 'shielded' ? '&kind=shielded' : ''),
    [['content-type', 'application/json'], ...(payment ? [['payment-signature', payment] as [string, string]] : [])], enc.encode(body));
  const raw = await collectBody(r);
  return { status: r.status, ok: r.status >= 200 && r.status < 300, paymentRequired: r.headers.find(([k]) => k.toLowerCase() === 'payment-required')?.[1], json: JSON.parse(dec.decode(raw)) };
}
