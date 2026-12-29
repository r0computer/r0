// U-codes: a credit code is claimed through the relay like a message, so r0 sees the code but not the address it came
// from. The answer is blind signatures on the device's requests: ordinary credits r0 cannot recognise later.
import { ohttpFetch, collectBody, type OhttpClientOpts } from './client.ts';
import { enc, dec } from './bytes.ts';

export async function codeCall(o: OhttpClientOpts, code: string, requests: string[]): Promise<{ status: number; json: any }> {
  const r = await ohttpFetch(o, 'POST', '/credits/code', [['content-type', 'application/json']], enc.encode(JSON.stringify({ code, requests })));
  return { status: r.status, json: JSON.parse(dec.decode(await collectBody(r))) };
}
/** The same normal form as the gateway's (case, spaces, dashes and the r0c- prefix do not matter). */
// NIGHT-53d: the code part has no 0, so everything up to the last R0C is the prefix and what came before it: quotes kept
// by a Docker env file, 'R0_CODE=' or 'Your code:' pasted with it.
export const normalCreditCode = (code: string) => { const u = code.toUpperCase(), i = u.lastIndexOf('R0C'); return (i < 0 ? u : u.slice(i + 3)).replace(/[^A-Z2-7]/g, ''); };
