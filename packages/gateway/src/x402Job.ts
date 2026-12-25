// X402-check: one paid x402 call for a job that has a result (a machine check now; notary and report later).
// Order: the payment is verified, the job runs, and only a finished result is settled. A job that cannot run or is
// refused costs nothing. The same payment sent again with the same request returns the same result (kept 7 days);
// sent with another request it is refused. One job at a time per paying wallet, daily limits per wallet and in total.
// Base Sepolia (test network) only: x402.ts's mainnet switch is not used here.
import { x402ResourceServer, HTTPFacilitatorClient, type FacilitatorClient } from '@x402/core/server';
import { encodePaymentRequiredHeader, decodePaymentSignatureHeader, encodePaymentResponseHeader } from '@x402/core/http';
import { ExactEvmScheme } from '@x402/evm/exact/server';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { json, type Req, type Res } from './types.ts';
import { authorizationError } from './x402.ts';
import type { PaidLookup } from './x402Paid.ts';
import type { Main2Guard, Reservation } from './main2.ts';
import { RateLimiter } from './ratelimit.ts';
import { bazaarJob, type JobListing } from './bazaar.ts';
import { log } from './log.ts';

export const TEST_NETWORK = 'eip155:84532';
export const MAIN_NETWORK = 'eip155:8453';
const KEEP_MS = 7 * 86_400_000;
/** X402-mainnet review (1): one payment buys one job. Check and notary cost the same, so one authorization fits both
 *  routes; every job in this process claims a payment here first, and the kept result names its job. */
const CLAIMS = new Map<string, { job: string; input: string; p: Promise<Res> }>();
const sigHash = (payload: any) => createHash('sha256').update(String(payload?.payload?.signature ?? '')).digest('hex');

export type JobOutcome = { ok: true; body: object } | { ok: false; status: number; error: string };
export interface PaidJobOpts<T> {
  name: string;
  price: string;
  usd: number;
  payTo: string;
  network?: string;
  /** X402-live (b): Base mainnet, only for the routes main2Gate opens (owner's MAIN2 GO); never by default */
  allowMainnet?: boolean;
  facilitator?: FacilitatorClient;
  facilitatorUrl?: string;
  /** public URL of the route (the 402 names it) */
  url: string;
  description: string;
  /** X402-live: x402 discovery data for the 402 (bazaar extension) */
  listing?: JobListing;
  /** reads the request body; a string is the reason it is refused (400, nothing verified or charged) */
  parse: (body: Uint8Array) => T | string;
  run: (input: T) => Promise<JobOutcome>;
  /** called when the payment for a result is settled, and again when the same payment asks again: must be idempotent
   *  (X402-notary: only a paid hash enters the batch) */
  onPaid?: (body: object) => void;
  /** limits and ledger per paying wallet and in total (Main2Guard with test-network limits) */
  cap: Main2Guard;
  lookup?: PaidLookup;
  /** where finished results are kept for a payment sent again (one file per payment, named by a hash) */
  dir: string;
  atOnce?: number;
  perIpPerMin?: number;
  /** X402-mainnet: how often and how long to look for a settlement on Base before answering 503 (tests shorten it) */
  confirmTries?: number;
  confirmWaitMs?: number;
  now?: () => number;
}

interface Kept { input: string; state: 'done' | 'unsettled'; tx?: string; block?: string; until: number; body: object; at: number;
  /** the job this payment bought (review 1); missing in files written before 2026-12-25 17:00 UTC (then: this job) */ job?: string;
  /** SHA-256 of the payment's signature: only the same signed payment gets the kept result (review, small) */ sig?: string;
  /** a settlement the facilitator reported but Base did not show yet (review 2): looked up again, never dropped */ reported?: string }

export function createPaidJob<T>(o: PaidJobOpts<T>) {
  const network = o.network ?? TEST_NETWORK;
  if (network !== TEST_NETWORK && !(network === MAIN_NETWORK && o.allowMainnet === true)) throw new Error(`x402 ${o.name}: only Base Sepolia (${TEST_NETWORK}) is enabled`);
  // X402-mainnet: on Base mainnet a facilitator's "settled" is not taken on its word (as for credit packs, x402.ts):
  // the transaction is read from the chain before the payment is booked or the result handed out.
  const mainnet = network === MAIN_NETWORK;
  if (mainnet && !o.lookup?.confirm) throw new Error(`x402 ${o.name}: mainnet needs a chain lookup that confirms each payment`);
  const now = o.now ?? Date.now;
  const fac = o.facilitator ?? new HTTPFacilitatorClient({ url: o.facilitatorUrl ?? 'https://x402.org/facilitator' });
  const server = new x402ResourceServer(fac).register(network as any, new ExactEvmScheme());
  let ready: Promise<void> | undefined;
  const init = () => (ready ??= server.initialize().catch((e) => { ready = undefined; throw e; }));
  fs.mkdirSync(o.dir, { recursive: true, mode: 0o700 });
  // review (1): named by the payment alone, so all jobs sharing this folder see one record per payment; files of the
  // older per-job name are still read (kept 7 days)
  const file = (authKey: string) => path.join(o.dir, createHash('sha256').update('job\n' + authKey).digest('hex') + '.json');
  const legacy = (authKey: string) => path.join(o.dir, createHash('sha256').update(o.name + '\n' + authKey).digest('hex') + '.json');
  const read = (authKey: string): Kept | undefined => {
    for (const f of [file(authKey), legacy(authKey)]) { try { const k = JSON.parse(fs.readFileSync(f, 'utf8')); return { ...k, job: k.job ?? o.name }; } catch { /* next */ } }
    return undefined;
  };
  const keep = (authKey: string, k: Kept) => { try { fs.writeFileSync(file(authKey), JSON.stringify(k), { mode: 0o600 }); } catch { log({ event: 'x402_job_keep_fail', reason: o.name }); } };
  const drop = (authKey: string) => { for (const f of [file(authKey), legacy(authKey)]) try { fs.unlinkSync(f); } catch { /* gone */ } };
  const sweep = () => {
    try { for (const n of fs.readdirSync(o.dir)) { const p = path.join(o.dir, n); try { if (now() - fs.statSync(p).mtimeMs > KEEP_MS) fs.unlinkSync(p); } catch { /* gone */ } } } catch { /* no dir */ }
  };
  sweep();
  setInterval(sweep, 3600_000).unref();
  const busyPayers = new Set<string>();
  const held = new Map<string, Reservation>();
  let active = 0;
  const ipLimit = new RateLimiter(o.perIpPerMin ?? 30, 60_000);
  const nothing = (status: number, error: string) => json(status, { error: /charged/.test(error) ? error : `${error}. Nothing was charged.` }, { 'cache-control': 'no-store, private' });

  async function requirements() {
    return server.buildPaymentRequirements({ scheme: 'exact', payTo: o.payTo, price: o.price, network: network as any, maxTimeoutSeconds: 300 });
  }

  async function handle(r: Req): Promise<Res> {
    try { await init(); } catch { return nothing(503, 'payment facilitator unreachable, try later'); }
    const reqs = await requirements();
    const sigHeader = r.headers['payment-signature'] ?? r.headers['x-payment'];
    if (!sigHeader) {
      // Without a payment the 402 comes first whatever the body (directories probe with an empty POST).
      const b = o.listing ? bazaarJob(o.listing) : undefined;
      const pr = await server.createPaymentRequiredResponse(reqs, { url: o.url, description: o.description, mimeType: 'application/json', ...(b?.resource ?? {}) }, 'Payment required', b?.extension);
      return { status: 402, headers: { 'content-type': 'application/json', 'payment-required': encodePaymentRequiredHeader(pr), 'access-control-expose-headers': 'payment-required', 'cache-control': 'no-store, private' }, body: pr };
    }
    if (ipLimit.hit(r.ip ?? 'relay') < 0) return nothing(429, 'too many paid requests from this address; wait a minute');
    const input = o.parse(r.body);
    if (typeof input === 'string') return nothing(400, input);
    let payload: any;
    try { payload = decodePaymentSignatureHeader(sigHeader); } catch { return nothing(400, 'bad payment header'); }
    const req = server.findMatchingRequirements(reqs, payload);
    if (!req) return nothing(402, 'payment does not match this price');
    const auth = payload?.payload?.authorization ?? {};
    const bad = authorizationError(auth, req, now());
    const authKey = `${req.asset}:${auth.from}:${auth.nonce}`.toLowerCase();
    const inputHash = createHash('sha256').update(r.body).digest('hex');
    // review (3): a payment sent again after its authorization expired still gets the result it paid for (7 days);
    // only a new payment must be inside its time window
    if (bad && !(bad === 'expired' && read(authKey))) return nothing(402, 'payment invalid: ' + bad);
    const run = CLAIMS.get(authKey);
    if (run) return run.job === o.name && run.input === inputHash ? run.p : nothing(402, 'this payment was sent with another request');
    const job = paid(authKey, inputHash, input, payload, req, auth).finally(() => CLAIMS.delete(authKey));
    CLAIMS.set(authKey, { job: o.name, input: inputHash, p: job });
    return job;
  }

  async function paid(authKey: string, inputHash: string, input: T, payload: any, req: any, auth: any): Promise<Res> {
    const from = String(auth.from).toLowerCase();
    const kept = read(authKey);
    if (kept && (kept.input !== inputHash || kept.job !== o.name)) return json(402, { error: 'this payment was sent with another request' }, { 'cache-control': 'no-store, private' });
    // only the same signed payment gets a kept result (from + nonce alone are public once it is on the chain)
    if (kept?.sig && kept.sig !== sigHash(payload)) return json(402, { error: 'this payment was sent with another signature' }, { 'cache-control': 'no-store, private' });
    if (kept?.state === 'done') { try { o.onPaid?.(kept.body); } catch { /* logged on the first call */ } return answer(kept); }
    if (kept?.state === 'unsettled') {
      // review (6): the stop switch holds for a payment asked for again too, unless money already moved (reported)
      const stop = o.cap.stopped();
      if (stop && !kept.reported) return json(429, { error: 'Paid requests are paused just now. This payment was not settled; send the same request again once they are open (nothing is charged twice).' }, { 'cache-control': 'no-store, private' });
      return settle(authKey, kept, payload, req, auth);
    }
    { const bad = authorizationError(auth, req, now()); if (bad) return nothing(402, 'payment invalid: ' + bad); } // a new payment: inside its time window
    const v: any = await server.verifyPayment(payload, req).catch(() => ({ isValid: false, invalidReason: 'facilitator unreachable' }));
    if (!v.isValid) return nothing(402, 'payment invalid: ' + String(v.invalidReason ?? 'unknown').slice(0, 80));
    if (busyPayers.has(from)) return nothing(429, 'this wallet already has a request running; one at a time');
    if (active >= (o.atOnce ?? 4)) return nothing(503, 'r0 is running as many paid requests as it takes at once; try again in a few seconds');
    const g = o.cap.reserve(from, o.usd);
    if (typeof g === 'string') return nothing(429, g);
    busyPayers.add(from); active++;
    let out: JobOutcome;
    try { out = await o.run(input); } catch (e: any) { out = { ok: false, status: 500, error: 'the request failed inside r0' }; log({ event: 'x402_job_error', reason: `${o.name}: ${String(e?.message ?? e).slice(0, 80)}` }); }
    finally { busyPayers.delete(from); active--; }
    if (!out.ok) { o.cap.release(g); log({ event: 'x402_job_refused', reason: o.name }); return nothing(out.status, out.error); }
    // Kept before any money moves: a device that lost the answer gets this result for the same payment.
    let block = 0n;
    if (o.lookup) { try { block = await o.lookup.height(); } catch { o.cap.release(g); return nothing(503, `${mainnet ? 'Base' : 'Base Sepolia'} could not be reached just now, so nothing was paid yet`); } }
    const k: Kept = { input: inputHash, state: 'unsettled', block: String(block), until: Number(auth.validBefore) * 1000, body: out.body, at: now(), job: o.name, sig: sigHash(payload) };
    keep(authKey, k);
    held.set(authKey, g);
    return settle(authKey, k, payload, req, auth);
  }

  async function settle(authKey: string, k: Kept, payload: any, req: any, auth: any): Promise<Res> {
    const q = { from: String(auth.from), nonce: String(auth.nonce), asset: req.asset, payTo: req.payTo, amount: String(req.amount), block: BigInt(k.block ?? 0) };
    const booked = (tx: string, header?: string) => {
      const g = held.get(authKey); held.delete(authKey);
      if (g) o.cap.commit(g, tx, 0); else o.cap.paidLate(q.from, o.usd, tx, 0);
      const d: Kept = { ...k, state: 'done', tx };
      keep(authKey, d);
      try { o.onPaid?.(k.body); } catch (e: any) { log({ event: 'x402_job_onpaid_fail', reason: `${o.name}: ${String(e?.message ?? e).slice(0, 60)}` }); }
      log({ event: 'x402_job_paid', reason: o.name });
      return answer(d, header);
    };
    const onchain = async () => (o.lookup ? o.lookup.paid(q) : undefined);
    const seenOnBase = async (tx: string) => {
      for (let i = 0; i < (o.confirmTries ?? 5); i++) {
        if (i) await new Promise((ok) => setTimeout(ok, o.confirmWaitMs ?? 2000));
        try { if (await o.lookup!.confirm!(tx, q)) return true; } catch { /* not readable yet */ }
      }
      return false;
    };
    const notYet = () => json(503, { error: 'the payment is not visible on Base yet, so its outcome is not known yet; send the same request again in a minute (nothing is charged twice)' }, { 'cache-control': 'no-store, private' });
    // review (2): a settlement the facilitator already reported is looked up first; it is never taken back
    if (mainnet && k.reported) { if (await seenOnBase(k.reported)) return booked(k.reported); }
    // Asked again after an unclear outcome: settling once more is safe (the authorization's nonce pays only once); a
    // refusal because it was already used is then found paid onchain below.
    // X402-mainnet: the nonce goes into the ledger's intent list before money moves, so the hourly reconciliation can
    // tell a lost sale (whatever its price) from a gift or dust sent to the payee. Not written: nothing is settled.
    if (!o.cap.intend(q.from, q.nonce, o.usd)) return json(503, { error: 'r0 could not record this payment; nothing was charged. Try again in a minute' }, { 'cache-control': 'no-store, private' });
    let s: any, clear = true;
    try { s = await server.settlePayment(payload, req); } catch (e: any) { clear = e?.name === 'SettleError' && Number(e?.statusCode) >= 400 && Number(e?.statusCode) < 500; s = { success: false, errorReason: String(e?.errorReason ?? e?.name ?? 'error') }; }
    if (s.success && mainnet) {
      // X402-mainnet: not seen on Base yet: stays unsettled with its reservation and the reported transaction; the same
      // request asked again looks that transaction up (and the payment by its nonce) and never drops it.
      const tx = String(s.transaction ?? '');
      if (!(await seenOnBase(tx))) { keep(authKey, { ...k, reported: tx || k.reported || 'unknown' }); log({ event: 'x402_job_settle_unconfirmed', reason: o.name }); return notYet(); }
    }
    if (s.success) return booked(String(s.transaction ?? ''), encodePaymentResponseHeader(s));
    let tx: string | undefined;
    try { tx = await onchain(); } catch { tx = undefined; clear = false; }
    if (tx) return booked(tx);
    if (k.reported) { log({ event: 'x402_job_settle_unconfirmed', reason: o.name }); return notYet(); } // money moved: never "nothing charged"
    if (!clear) { log({ event: 'x402_job_settle_unknown', reason: o.name }); return json(503, { error: 'the payment\'s outcome is not known yet; send the same request again in a minute (nothing is charged twice)' }, { 'cache-control': 'no-store, private' }); }
    const g = held.get(authKey); if (g) { o.cap.release(g); held.delete(authKey); }
    o.cap.refused(q.from, q.nonce); // review (4): a transfer with this nonce later is a refund, not a reason to stop sales
    drop(authKey);
    log({ event: 'x402_job_settle_fail', reason: `${o.name}: ${String(s.errorReason ?? '').slice(0, 60)}` });
    return nothing(402, 'payment settlement failed');
  }

  function answer(k: Kept, header?: string): Res {
    return { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store, private', ...(header ? { 'payment-response': header, 'access-control-expose-headers': 'payment-response' } : {}) },
      body: { ...k.body, payment: { network, testNetwork: network === TEST_NETWORK, tx: k.tx || undefined } } };
  }

  return { handle, server };
}

/** X402-live (b): where a job is also sold on Base mainnet (only while main2Gate is open: owner's MAIN2 GO, payee,
 *  CDP key). Same job, own route `/<job>/base`, the mainnet ledger shared with credit sales (one reconciliation). */
export interface MainSale { payTo: string; facilitator: FacilitatorClient; cap: Main2Guard; lookup?: PaidLookup; confirmTries?: number; confirmWaitMs?: number }

/** The test-network job and, with `main`, its mainnet twin. Returns the routes POST /<path> and POST /<path>/base. */
export function paidJobRoutes<T>(path: string, o: PaidJobOpts<T>, main?: MainSale): Record<string, (r: Req) => Promise<Res>> {
  const test = createPaidJob(o);
  const routes: Record<string, (r: Req) => Promise<Res>> = { [`POST ${path}`]: (r) => test.handle(r) };
  if (main) {
    const m = createPaidJob<T>({ ...o, name: `${o.name}-base`, network: MAIN_NETWORK, allowMainnet: true, payTo: main.payTo, facilitator: main.facilitator, facilitatorUrl: undefined,
      cap: main.cap, lookup: main.lookup, confirmTries: main.confirmTries, confirmWaitMs: main.confirmWaitMs, url: `${o.url}/base`, description: o.description.replace(/ ?\((paid )?on the Base Sepolia test network\)| \(Base Sepolia test network\)/, ' (paid in USDC on Base)') });
    routes[`POST ${path}/base`] = (r) => m.handle(r);
  }
  return routes;
}

/** For the free GET of a job: where it is sold on Base mainnet, or that it is not (yet). */
export const mainInfo = (path: string, main?: MainSale) => (main
  ? { route: `https://app.r0.computer/api${path}/base`, network: MAIN_NETWORK, payTo: main.payTo, asset: 'USDC' }
  : 'not sold for real USDC on Base yet (test network only)');
