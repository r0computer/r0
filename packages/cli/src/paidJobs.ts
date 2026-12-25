// X402-live: the SDK side of r0's x402 shelf (test network): one paid machine check, one notary timestamp, one chain
// report, each in one call. The request travels sealed through the relay like a message, so r0 sees the paying wallet
// but not this computer's address. Before anything is signed, the payment request is checked against the prices and
// r0's address pinned in this code (payCheck.ts); the result is then checked here without asking r0 (signature,
// evidence, receipt). r0 settles a payment only for a finished result; the same payment sent again returns the same
// result, so an answer lost on the way is asked for again with the same signed payment, never paid twice.
import { config, relayOpts, verifyCheckFile, verifyNotary, verifyReportFile, DEFAULT_API, type Options } from './sdk.ts';
import { ohttpFetch, collectBody } from '../../attest/src/client.ts';
import { checkJobPaymentRequest, PAY_NETWORK, MAIN_NETWORK } from '../../attest/src/payCheck.ts';
import { enc, dec } from '../../attest/src/bytes.ts';
import type { Payer } from './agent.ts';

export type PaidJob = 'check' | 'notary' | 'report';
export interface PaidOptions extends Options { privateKey?: `0x${string}`; wallet?: Payer; rpc?: string; rpcBase?: string; /** 'base': real USDC on Base mainnet, only while r0 sells it there (MAIN2) and its payee is pinned in this code */ network?: 'base-sepolia' | 'base'; /** tries when the outcome is unclear (default 4) */ tries?: number; wait?: (ms: number) => Promise<void> }

const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));
const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

async function call(o: PaidOptions, cfg: any, job: PaidJob, body: Uint8Array, payment?: string) {
  const r = await ohttpFetch(relayOpts(o, cfg), 'POST', '/' + job + (o.network === 'base' ? '/base' : ''), [['content-type', 'application/json'], ...(payment ? [['payment-signature', payment] as [string, string]] : [])], body);
  const raw = await collectBody(r);
  let json: any = {};
  try { json = JSON.parse(dec.decode(raw)); } catch { /* not JSON */ }
  return { status: r.status, paymentRequired: r.headers.find(([k]) => k.toLowerCase() === 'payment-required')?.[1], json };
}

/** One paid job: ask for the price, check it against this code's pins, sign once, send, and on an unclear outcome send
 *  the same signed payment again (r0 returns the same result and never settles twice). Throws with 'nothing was paid'
 *  or the server's reason when no result came. */
export async function paidJob(o: PaidOptions, job: PaidJob, input: object): Promise<{ body: any; tx?: string }> {
  if (!o.privateKey && !o.wallet) throw new Error('a paid job needs privateKey or wallet (Base Sepolia test USDC); nothing was paid');
  const main = o.network === 'base';
  const [{ x402Client }, http, { ExactEvmScheme }, { privateKeyToAccount }, viem, { baseSepolia, base }] = await Promise.all([
    import('@x402/core/client'), import('@x402/core/http'), import('@x402/evm/exact/client'), import('viem/accounts'), import('viem'), import('viem/chains')]);
  const cfg: any = await config(o);
  const body = enc.encode(JSON.stringify(input));
  const first = await call(o, cfg, job, body);
  if (main && first.status === 404) throw new Error(`nothing was paid: this r0 server does not sell the ${job} for real USDC on Base right now`);
  if (first.status !== 402 || !first.paymentRequired) throw new Error(`nothing was paid: expected a payment request, got ${first.status}${first.json?.error ? ` (${String(first.json.error).slice(0, 120)})` : ''}`);
  const pr = http.decodePaymentRequiredHeader(first.paymentRequired);
  checkJobPaymentRequest(pr, job, new URL(o.api ?? DEFAULT_API, 'http://local').hostname, main ? 'main' : 'test');
  const account: Payer = o.wallet ?? privateKeyToAccount(o.privateKey!);
  const pub = viem.createPublicClient({ chain: main ? base : baseSepolia, transport: viem.http(main ? o.rpcBase ?? 'https://mainnet.base.org' : o.rpc ?? 'https://sepolia.base.org') });
  const signer = { address: account.address, signTypedData: (m: any) => account.signTypedData(m), readContract: (a: any) => pub.readContract(a) };
  const payload = await new x402Client().register((main ? MAIN_NETWORK : PAY_NETWORK) as any, new ExactEvmScheme(signer as any)).createPaymentPayload(pr);
  const header = http.encodePaymentSignatureHeader(payload);
  const wait = o.wait ?? sleep, tries = Math.max(1, o.tries ?? 4);
  let why = 'no answer from r0';
  for (let i = 0; i < tries; i++) {
    if (i) await wait(Math.min(30_000, 5_000 * 2 ** (i - 1)));
    let r;
    try { r = await call(o, cfg, job, body, header); } catch { why = 'no complete answer from r0'; continue; }
    if (r.status === 200) { const { payment, ...rest } = r.json ?? {}; return { body: rest, tx: typeof payment?.tx === 'string' ? payment.tx : undefined }; }
    why = String(r.json?.error ?? `status ${r.status}`).slice(0, 200);
    // 503 with an unknown outcome, or no complete answer: the same payment again. Anything else is final.
    if (!(r.status === 503 && /not known yet|try again/.test(why))) throw new Error(why);
  }
  throw new Error(`${why}; the result can still be asked for with the same payment for 7 days (nothing is charged twice)`);
}

const tx = (t?: string) => (t && HEX32.test(t) ? t : undefined);
const paidOn = (o: PaidOptions, t?: string) => (o.network === 'base' ? { network: MAIN_NETWORK, testNetwork: false as const, tx: tx(t) } : { network: PAY_NETWORK, testNetwork: true as const, tx: tx(t) });

/** A paid machine check of a model's enclave, on a nonce made here; verified here (signature, evidence, every check
 *  repeated offline). `key`: pin r0's check-key from the key log. */
export async function paidCheck(o: PaidOptions & { model: string; key?: string }) {
  if (typeof o.model !== 'string' || !o.model) throw new Error('give a model id');
  const nonce = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
  const { body, tx: t } = await paidJob(o, 'check', { model: o.model, nonce });
  if (body?.check?.input?.nonce !== nonce) throw new Error('the check r0 returned is not on this nonce (paid; keep the file and report it)');
  const verdict = await verifyCheckFile(body, { key: o.key });
  return { result: body, verdict, payment: paidOn(o, t) };
}

/** A paid timestamp for one 32-byte hash (made on this side; nothing else is sent). The note comes at once; its
 *  Merkle proof and transaction follow after the next hourly batch (`r0 verify-notary` or verifyNotary). */
export async function paidNotary(o: PaidOptions & { hash: string; key?: string }) {
  if (!HEX32.test(String(o.hash))) throw new Error('hash: 0x and 64 hex characters (a 32-byte hash made on your side)');
  const hash = o.hash.toLowerCase();
  const { body, tx: t } = await paidJob(o, 'notary', { hash });
  if (body?.note?.hash !== hash) throw new Error('the note r0 returned is for another hash (paid; keep the file and report it)');
  const status = await verifyNotary(body, o);
  return { result: body, status, payment: paidOn(o, t) };
}

/** A paid report on one Base address: facts read at one block, text by a Verified model, with its receipt; the receipt
 *  and that it covers exactly these facts and this text are checked here. It cannot show that the facts are right. */
export async function paidReport(o: PaidOptions & { address: string }) {
  if (!ADDRESS.test(String(o.address))) throw new Error('address: 0x and 40 hex characters');
  const { body, tx: t } = await paidJob(o, 'report', { address: o.address });
  if (String(body?.report?.facts?.address ?? '').toLowerCase() !== o.address.toLowerCase()) throw new Error('the report r0 returned is for another address (paid; keep the file and report it)');
  const verdict = await verifyReportFile(body, o);
  return { result: body, verdict, payment: paidOn(o, t) };
}
