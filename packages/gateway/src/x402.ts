// Paid credits via x402 (USDC, EIP-3009 "exact" scheme). Base Sepolia only; mainnet needs X402_ALLOW_MAINNET=true,
// which stays off. The buyer sends blinded token requests together with the payment; r0 learns "address X paid
// for N credits" but the credits it signs are blinded, so later chats cannot be linked to this payment.
import { x402ResourceServer, HTTPFacilitatorClient, type FacilitatorClient } from '@x402/core/server';
import { encodePaymentRequiredHeader, decodePaymentSignatureHeader, encodePaymentResponseHeader } from '@x402/core/http';
import { ExactEvmScheme } from '@x402/evm/exact/server';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { json, type Handler, type Req, type Res } from './types.ts';
import type { CreditIssuer } from './credits.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';
import { log } from './log.ts';
import { bazaarResource, bazaarExtension } from './bazaar.ts';
import type { PaidLookup } from './x402Paid.ts';
import { routeSmartPayments, smartFacilitator } from './x402Smart.ts';
import type { Main2Guard, Reservation } from './main2.ts';

export interface Pack { id: string; credits: number; price: string; usd: number }
export const PACKS: Pack[] = [
  { id: 'p100', credits: 100, price: '$0.10', usd: 0.1 },
  { id: 'p500', credits: 500, price: '$0.50', usd: 0.5 },
  { id: 'p1000', credits: 1000, price: '$1.00', usd: 1 },
];
export const MAX_TOKENS_PER_REQUEST = 1000;

/** X-402known: the signed EIP-3009 authorization itself must pay this pack to r0, checked here before any facilitator
 *  call. The x402 matching step compares only the requirements the buyer echoes back (`accepted`), not the signed
 *  values, so without this a wrong or hostile facilitator would be trusted on amount, payee and time window. */
/** SEC-self: the longest time window r0 accepts beyond the 402's maxTimeoutSeconds (clients sign now + maxTimeoutSeconds;
 *  the margin covers a fast clock). Without an upper bound an authorization valid for years could be settled long after
 *  the onchain lookup window (LOOK_BLOCKS), so a late settlement would take the money without credits, and a held
 *  reservation would never be swept. */
export const AUTH_SLACK_SECONDS = 600;
export function authorizationError(auth: any, req: { amount: string; payTo: string; maxTimeoutSeconds?: number }, nowMs = Date.now()): string | undefined {
  const hex = (v: unknown, n: number) => typeof v === 'string' && new RegExp(`^0x[0-9a-fA-F]{${n}}$`).test(v);
  const int = (v: unknown) => (typeof v === 'string' && /^\d{1,78}$/.test(v)) || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0);
  if (!auth || typeof auth !== 'object') return 'no authorization';
  if (!hex(auth.from, 40)) return 'bad payer';
  if (!hex(auth.to, 40) || auth.to.toLowerCase() !== req.payTo.toLowerCase()) return 'pays another address';
  if (!int(auth.value) || BigInt(auth.value) !== BigInt(req.amount)) return 'wrong amount';
  if (!hex(auth.nonce, 64)) return 'bad nonce';
  if (!int(auth.validAfter) || !int(auth.validBefore)) return 'bad time window';
  const now = BigInt(Math.floor(nowMs / 1000));
  if (BigInt(auth.validAfter) > now + 5n) return 'not valid yet';
  if (BigInt(auth.validBefore) <= now + 5n) return 'expired';
  if (BigInt(auth.validBefore) > now + BigInt((req.maxTimeoutSeconds ?? 300) + AUTH_SLACK_SECONDS)) return 'valid for too long';
  return undefined;
}

export interface X402Opts { payTo: string; network: string; facilitatorUrl?: string; facilitator?: FacilitatorClient; allowMainnet?: boolean;
  /** P4e: r0's own settlement for passkey (smart) accounts; given only with the Base Sepolia testnet key */ smart?: FacilitatorClient | `0x${string}`;
  /** U-payresume: file that remembers settled purchases (a hash of payment and token requests, and the transaction) */ settledFile?: string;
  /** U-settleunknown: looks a payment up onchain when the facilitator's answer is missing or unclear */ lookup?: PaidLookup;
  /** MAIN2 (switched off): launch limits, stop switch and ledger for Base mainnet purchases */ guard?: Main2Guard;
  /** SEC-self: daily limits for test-network sales (test USDC is free from a faucet, the credits are not); the same
   *  reservations and ledger as `guard`, without its mainnet-only chain confirmation */ cap?: Main2Guard;
  /** S1f: the issuer of bought Shielded credits (POST /credits/buy?pack=..&kind=shielded); absent while Shielded is off */ shielded?: () => CreditIssuer | undefined;
  /** X-openapi: public path prefix of these routes in the 402 resource URL ('/credits/base' for mainnet); default '/credits' */ prefix?: string;
  /** MAIN-all: how often and how long to wait for a settlement to show on the chain (mainnet) */ confirmTries?: number; confirmWaitMs?: number }

export function createPayments(issuer: CreditIssuer, o: X402Opts) {
  if (o.network !== 'eip155:84532' && !o.allowMainnet) throw new Error('x402: only Base Sepolia (eip155:84532) is enabled');
  if (o.network !== 'eip155:84532' && !o.guard) throw new Error('x402: mainnet purchases need the MAIN2 guard (limits, stop, ledger)');
  const pub = o.facilitator ?? new HTTPFacilitatorClient({ url: o.facilitatorUrl ?? 'https://x402.org/facilitator' });
  const smart = typeof o.smart === 'string' ? smartFacilitator(o.smart) : o.smart;
  const fac = smart && o.network === 'eip155:84532' ? routeSmartPayments(pub, smart) : pub;
  const lim = o.guard ?? o.cap; // limits and ledger (mainnet: guard; test network: cap)
  const server = new x402ResourceServer(fac).register(o.network as any, new ExactEvmScheme());
  // U-payresume: the same payment with the same blinded requests gets the same signatures again (blind signing is
  // deterministic), so a device that lost the answer can ask once more. Never more credits than were paid for.
  const settled = new Map<string, string>();
  // Written after a payment verified and before it is settled: authorization -> the one request it may pay for. Someone
  // who sees the used authorization onchain cannot claim credits with it, and one payment never pays for two requests.
  const tried = new Map<string, { id: string; block: bigint }>();
  if (o.settledFile && fs.existsSync(o.settledFile)) for (const l of fs.readFileSync(o.settledFile, 'utf8').split('\n')) {
    const [k, a, b, c] = l.split(' ');
    if (k === 'try') tried.set(a, { id: b, block: BigInt(c || 0) }); else if (k) settled.set(k, a ?? '');
  }
  const running = new Map<string, Promise<Res>>();
  // X-402known (known limit): a reservation whose payment outcome is unknown (facilitator down, settlement not visible
  // yet) is kept here by authorization, not dropped. The device asking again books it once; otherwise sweepHolds()
  // asks the chain after the authorization expired: not paid -> released, paid -> booked (and not booked again later).
  const holds = new Map<string, { r: Reservation; until: number; q: { from: string; nonce: string; asset: string; payTo: string; amount: string }; credits: number; booked?: string }>();
  async function sweepHolds(now = Date.now()) {
    if (!lim || !o.lookup) return;
    for (const [k, h] of holds) {
      if (h.booked) { if (now > h.until + 7 * 86_400_000) holds.delete(k); continue; }
      if (now < h.until + 10 * 60_000) continue; // the authorization may still be used until validBefore
      let tx: string | undefined;
      try { tx = await o.lookup.paid({ ...h.q, block: tried.get(k)?.block ?? 0n }); } catch { continue; } // unknown: ask again later
      if (tx) { lim.commit(h.r, tx, h.credits); h.booked = tx; log({ event: 'x402_hold_booked' }); }
      else { lim.release(h.r); holds.delete(k); log({ event: 'x402_hold_released' }); }
    }
  }
  if (lim && o.lookup) setInterval(() => { sweepHolds().catch(() => {}); }, 60_000).unref();
  // Verified purchases keep the id they always had (settled.txt of earlier days stays valid).
  const purchaseId = (sig: string, body: Uint8Array, kind: string) => { const h = createHash('sha256'); if (kind !== 'verified') h.update(kind + '\n'); return h.update(sig).update('\n').update(body).digest('hex'); };
  let ready: Promise<void> | undefined;
  const init = () => (ready ??= server.initialize().catch((e) => { ready = undefined; throw e; }));

  const routes: Record<string, Handler> = {
    'GET /credits/packs': async () => json(200, { packs: PACKS, network: o.network, payTo: o.payTo, asset: 'USDC', smartAccounts: !!smart && o.network === 'eip155:84532' }),
    // POST /credits/buy?pack=p100  body {requests:[b64url TokenRequest...]}  header PAYMENT-SIGNATURE (x402 v2)
    'POST /credits/buy': (r) => noStore(buy(r, r.query.get('pack'))),
    // X-openapi: one path per pack, so a directory probe without a query string gets the pack's 402 (fixed price each)
    ...Object.fromEntries(PACKS.map((p) => [`POST /credits/buy/${p.id}`, (r: Req) => noStore(buy(r, p.id, true))])),
  };
  // X-402known (FA-4): no cache or proxy may keep or replay a purchase answer (signed credits, 402 terms, errors).
  async function noStore(p: Promise<Res>): Promise<Res> { const r = await p; return { ...r, headers: { ...(r.headers ?? {}), 'cache-control': 'no-store, private' } }; }

  async function buy(r: Req, packId: string | null, inPath = false): Promise<Res> {
      const pack = PACKS.find((p) => p.id === packId);
      if (!pack) return json(400, { error: 'unknown pack' });
      // S1f: kind=shielded signs with the Shielded credit key. Only a payment ever reaches that key (never the free tier).
      const kind = r.query.get('kind') ?? 'verified';
      if (kind !== 'verified' && kind !== 'shielded') return json(400, { error: 'unknown kind' });
      const signer = kind === 'shielded' ? o.shielded?.() : issuer;
      if (!signer) return json(404, { error: 'Shielded credits are not on sale: Shielded models are not switched on' });
      try { await init(); } catch { return json(503, { error: 'payment facilitator unreachable, try later' }); }
      const requirements = await server.buildPaymentRequirements({ scheme: 'exact', payTo: o.payTo, price: pack.price, network: o.network as any, maxTimeoutSeconds: 300 });
      const sigHeader = r.headers['payment-signature'] ?? r.headers['x-payment'];
      if (!sigHeader) {
        const pr = await server.createPaymentRequiredResponse(requirements, { url: `https://app.r0.computer/api${o.prefix ?? '/credits'}/buy${inPath ? `/${pack.id}${kind === 'shielded' ? '?kind=shielded' : ''}` : `?pack=${pack.id}${kind === 'shielded' ? '&kind=shielded' : ''}`}`, description: `${pack.credits} r0 ${kind === 'shielded' ? 'Shielded ' : ''}credits`, mimeType: 'application/json', ...(kind === 'verified' ? bazaarResource() : {}) },
          'Payment required', kind === 'verified' ? bazaarExtension(pack.credits) : undefined);
        return { status: 402, headers: { 'content-type': 'application/json', 'payment-required': encodePaymentRequiredHeader(pr), 'access-control-expose-headers': 'payment-required' }, body: pr };
      }
      // X-402first: without a payment the 402 comes first, whatever the body (directories probe with an empty POST);
      // the blinded requests are checked only with a payment, before anything is verified or settled.
      let reqs: string[];
      try { reqs = JSON.parse(new TextDecoder().decode(r.body)).requests; } catch { return json(400, { error: 'bad json' }); }
      if (!Array.isArray(reqs) || reqs.length !== pack.credits) return json(400, { error: `send exactly ${pack.credits} blinded token requests` });
      // The kind is part of the id: one payment answered again must never be signed by the other key.
      const id = purchaseId(sigHeader, r.body, kind);
      const again = running.get(id);
      if (again) return again;
      const job = settle(r, pack, reqs, sigHeader, requirements, id, signer, kind).finally(() => running.delete(id));
      running.set(id, job);
      return job;
  }
  async function settle(r: Req, pack: Pack, reqs: string[], sigHeader: string, requirements: Awaited<ReturnType<typeof server.buildPaymentRequirements>>, id: string, issuer: CreditIssuer, kind: string): Promise<Res> {
      const done = settled.get(id);
      if (done !== undefined) {
        try { return json(200, { responses: (await issuer.issue(reqs.map(b64urlDecode))).map(b64url), tx: done || undefined }); } catch { return json(400, { error: 'invalid token request' }); }
      }
      let payload: any;
      try { payload = decodePaymentSignatureHeader(sigHeader); } catch { return json(400, { error: 'bad payment header' }); }
      const req = server.findMatchingRequirements(requirements, payload);
      if (!req) return json(402, { error: 'payment does not match this pack' });
      const auth = payload?.payload?.authorization ?? {};
      const bad = authorizationError(auth, req);
      if (bad) return json(402, { error: 'payment invalid: ' + bad });
      const authKey = typeof auth.from === 'string' && typeof auth.nonce === 'string' ? `${req.asset}:${auth.from}:${auth.nonce}`.toLowerCase().replace(/\s/g, '') : undefined;
      const before = authKey ? tried.get(authKey) : undefined;
      if (before && before.id !== id) return json(402, { error: 'this payment was sent with another request' });
      const onchain = async () => {
        const t = authKey ? tried.get(authKey) : undefined;
        return t && o.lookup ? o.lookup.paid({ from: auth.from, nonce: auth.nonce, asset: req.asset, payTo: req.payTo, amount: String(req.amount), block: t.block }) : undefined;
      };
      let held: Reservation | undefined;
      const issued = async (tx: string, paymentResponse?: string): Promise<Res> => {
        if (lim) {
          const h = authKey ? holds.get(authKey) : undefined;
          if (h) { if (!h.booked) lim.commit(h.r, tx, pack.credits); if (authKey) holds.delete(authKey); }
          else if (held) lim.commit(held, tx, pack.credits);
          else lim.paidLate(String(auth.from), pack.usd, tx, pack.credits);
          held = undefined;
        }
        const resps = await issuer.issue(reqs.map(b64urlDecode));
        settled.set(id, tx);
        if (o.settledFile) fs.appendFileSync(o.settledFile, `${id} ${tx}\n`, { mode: 0o600 });
        log({ event: 'credits_paid', credits: pack.credits, chain: o.network, ...(kind === 'shielded' ? { reason: kind } : {}) });
        return { status: 200, headers: { 'content-type': 'application/json', ...(paymentResponse ? { 'payment-response': paymentResponse, 'access-control-expose-headers': 'payment-response' } : {}) }, body: { responses: resps.map(b64url), tx: tx || undefined } };
      };
      // U-lookup: a lookup that failed is not "not paid". The device drops a purchase it is told was not paid.
      const unknown = () => json(503, { error: 'this payment could not be looked up on Base Sepolia just now' });
      if (before) { // tried before: did it go through?
        let tx: string | undefined;
        try { tx = await onchain(); } catch { return unknown(); }
        if (tx) return issued(tx);
      }
      const v = await server.verifyPayment(payload, req);
      if (!(v as any).isValid) return json(402, { error: 'payment invalid: ' + ((v as any).invalidReason ?? 'unknown') });
      // Sign first (cheap, deterministic), settle second; if settlement fails nothing is returned.
      try { await issuer.issue(reqs.map(b64urlDecode)); } catch { return json(400, { error: 'invalid token request' }); }
      if (authKey && !before) {
        // Two requests with one authorization at the same time: the first one to get here has it.
        // Without the chain height a lost result could never be looked up, so nothing is settled then.
        let block = 0n;
        if (o.lookup) { try { block = await o.lookup.height(); } catch { return json(503, { error: 'Base Sepolia could not be reached just now, so nothing was paid yet' }); } }
        const now = tried.get(authKey);
        if (now && now.id !== id) return json(402, { error: 'this payment was sent with another request' });
        tried.set(authKey, { id, block });
        if (o.settledFile) fs.appendFileSync(o.settledFile, `try ${authKey} ${id} ${block}\n`, { mode: 0o600 });
      }
      // MAIN2: limits are taken before any money moves; refused means nothing was settled.
      const prior = authKey ? holds.get(authKey) : undefined;
      // SEC-self (review B5): the stop switch also holds for a device asking again with a reservation it already holds
      // (the reservation stays held: the earlier attempt may still settle, and the chain decides it later)
      if (lim && prior && !prior.booked && lim.stopped()) return json(429, { error: (lim.reserve(String(auth.from ?? ''), pack.usd) as string) });
      if (lim && prior && !prior.booked) held = prior.r; // asked again: the reservation it already holds
      else if (lim) {
        const g = lim.reserve(String(auth.from ?? ''), pack.usd);
        if (typeof g === 'string') return json(429, { error: g });
        held = g;
        if (authKey) holds.set(authKey, { r: g, until: Number(auth.validBefore) * 1000, credits: pack.credits, q: { from: String(auth.from), nonce: String(auth.nonce), asset: req.asset, payTo: req.payTo, amount: String(req.amount) } });
      }
      // X402-mainnet: the nonce is recorded before money moves (see Main2Guard.intend); not written: nothing is settled
      if (lim && !lim.intend(String(auth.from ?? ''), String(auth.nonce ?? ''), pack.usd)) { if (held && !prior) { lim.release(held); held = undefined; if (authKey) holds.delete(authKey); } return json(503, { error: 'r0 could not record this payment; nothing was charged. Try again in a minute' }); }
      let s: any, clear = true;
      // SEC-self (F8): only a facilitator's clear refusal (an answer with success false, or a 4xx SettleError) means "not
      // settled". A timeout, a dropped connection or a 5xx may still land onchain while the authorization is valid; the
      // device drops a purchase it is told failed, so that would take the money without credits.
      try { s = await server.settlePayment(payload, req); } catch (e: any) { clear = e?.name === 'SettleError' && Number(e?.statusCode) >= 400 && Number(e?.statusCode) < 500; s = { success: false, errorReason: String(e?.errorReason ?? e?.name ?? 'error') }; }
      if (!s.success) {
        let tx: string | undefined;
        // unknown outcome: the reservation stays held (counts against the limits) until the device asks again or
        // sweepHolds() finds out after the authorization expired
        try { tx = await onchain(); } catch { log({ event: 'x402_lookup_fail' }); return unknown(); }
        if (tx) return issued(tx);
        if (!clear) { log({ event: 'x402_settle_unknown', reason: String(s.errorReason).slice(0, 80) }); return json(503, { error: 'the payment\'s outcome is not known yet; ask again in a minute (nothing is charged twice)' }); }
        if (held) { lim!.release(held); held = undefined; if (authKey) holds.delete(authKey); }
        lim?.refused(String(auth.from ?? ''), String(auth.nonce ?? '')); // X402-mainnet review (4)
        log({ event: 'x402_settle_fail', reason: String(s.errorReason ?? '').slice(0, 80) });
        return json(402, { error: 'payment settlement failed' });
      }
      // MAIN-all: on mainnet the settlement is read from the chain before a credit is signed (a facilitator's word is not
      // enough). Not seen yet: the reservation stays held and the device asks again; that asks the chain (onchain()).
      if (o.guard && o.lookup?.confirm) {
        const q = { from: String(auth.from), nonce: String(auth.nonce), asset: req.asset, payTo: req.payTo, amount: String(req.amount) };
        let seen = false;
        for (let i = 0; i < (o.confirmTries ?? 5) && !seen; i++) {
          if (i) await new Promise((ok) => setTimeout(ok, o.confirmWaitMs ?? 2000));
          try { seen = await o.lookup.confirm(String(s.transaction ?? ''), q); } catch { /* not readable yet */ }
        }
        if (!seen) { log({ event: 'x402_settle_unconfirmed' }); return json(503, { error: 'the payment is not visible on Base yet; ask again in a minute (nothing is charged twice)' }); }
      }
      return issued(String(s.transaction ?? ''), encodePaymentResponseHeader(s));
  }
  return { routes, server, sweepHolds };
}
