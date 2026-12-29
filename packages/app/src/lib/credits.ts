// Unlinkable credits: blind-signed Privacy Pass tokens kept in the encrypted vault.
import { checkPaymentRequest, PACK_PRICES } from '../../../attest/src/payCheck.ts';
import { b64url, b64urlDecode } from '../../../attest/src/bytes.ts';
import * as vault from './vault.ts';
import { API, ohttp, type Config } from './api.ts';
import { oneAtATime } from './keyQueue.ts';
import { creditsAfter, unspentOf, purchaseOver, DOUBT_WAIT_MS } from '../../../attest/src/creditSettle.ts';
import { append, USAGE_KEY, type UsageEntry, type UsageKind } from './usage.ts';
import { getWallet, connectWallet, x402Signer, mainnetPayRefusal, SMART_PAY_OFF } from './wallet.ts';
import { withLocalReset } from './utcReset.ts';
import { browserEth } from './browserWallet.ts';

/** NIGHT-1h: a test-USDC purchase without any wallet to pay from. */
export const NO_PAY_WALLET = 'Create a payment wallet in Account, or connect a browser wallet (Base Sepolia), to pay with test USDC. Nothing was paid.';
/** SA-sharedip: today's free claim was refused (429) for this network address; remembered per UTC day on this device. */
export const FREE_REFUSED = 'r0-free-refused-';
const utcDay = () => new Date().toISOString().slice(0, 10);
export function freeRefusedToday(): boolean { try { return !!localStorage.getItem(FREE_REFUSED + utcDay()); } catch { return false; } }
/** FREE-day: why today's claim was refused: this network address took its share ('address'), or the free credits for
 *  everyone together are used up ('all'; the gateway's FREE_ALL_USED_UP). The two need different words. */
export const FREE_ALL_START = "Today's free credits for everyone are used up";
export function freeRefusedKind(): '' | 'address' | 'all' { try { const v = localStorage.getItem(FREE_REFUSED + utcDay()); return !v ? '' : v === 'all' ? 'all' : 'address'; } catch { return ''; } }
/** The kind of a refused claim from its error (429 only). */
export const refusalKind = (e: any): 'address' | 'all' => (String(e?.message ?? '').startsWith(FREE_ALL_START) ? 'all' : 'address');
export function setFreeRefused(on: boolean | 'all'): void { try { if (on) localStorage.setItem(FREE_REFUSED + utcDay(), on === 'all' ? 'all' : '1'); else localStorage.removeItem(FREE_REFUSED + utcDay()); } catch { /* storage off */ } }

/** S1f: one wallet of blind credits. Verified credits (the default key, free and bought) and bought Shielded credits
 *  (their own key and origin, only bought) are kept apart: their own vault entries, locks, open purchases and doubts. */

export interface Pocket { vault: string; key(c: Config): string; origin?: string[]; kind?: 'shielded' | 'base' }
const VERIFIED: Pocket = { vault: 'credits', key: (c) => c.issuerKey };
/** MAIN2 (off): credits bought with real USDC on Base; own key and origin (= MAIN2_ORIGIN). */
const BASE: Pocket = { vault: 'base-credits', key: (c) => c.main2?.key ?? '', origin: ['credits-base.r0.computer'], kind: 'base' };
const SHIELDED: Pocket = { vault: 'shielded-credits', key: (c) => c.shielded?.creditKey ?? '', origin: ['shielded-credit.r0.computer'], kind: 'shielded' }; // = SHIELDED_CREDIT_ORIGIN (a unit test checks it; importing it here would load the token libraries with the page)

function pocket(P: Pocket) {
  interface Wallet { issuerKey: string; tokens: string[]; /** the last free claim that was added (U-freeclaim) */ free?: string }

  async function load(c: Config): Promise<Wallet> {
    const w = (await vault.get<Wallet>(P.vault)) ?? { issuerKey: P.key(c), tokens: [] };
    if (w.issuerKey !== P.key(c)) return { issuerKey: P.key(c), tokens: [] }; // issuer key rotated: old tokens are void
    return w;
  }
  async function balance(c: Config): Promise<number> { return (await load(c)).tokens.length; }

  // Read-modify-write of the token list is serialized: two answers running at once (compare mode) must never
  // take the same token, and a refund must not overwrite a concurrent take.
  // U-credtabs: the lock also holds between tabs (Web Locks), so two tabs cannot take the same token or drop new ones.
  const locked = <T>(f: () => Promise<T>): Promise<T> => oneAtATime(P.vault, f);

  /** Usage history lives next to the wallet and is written under the same lock. */
  async function log(kind: UsageKind, n: number, model?: string, search = false) {
    if (!n) return;
    const e: UsageEntry = { at: new Date().toISOString(), kind, credits: n, ...(model ? { model } : {}), ...(search ? { search } : {}), ...(P.kind === 'base' ? { net: 'base' as const } : {}) };
    // The history is a convenience: when it cannot be written (full disk), the credits just taken or added must not be lost.
    try { await vault.put(USAGE_KEY, append((await vault.get<UsageEntry[]>(USAGE_KEY)) ?? [], e)); } catch { /* not logged */ }
  }
  async function usage(): Promise<UsageEntry[]> { return (await vault.get<UsageEntry[]>(USAGE_KEY)) ?? []; }
  function clearUsage(): Promise<void> { return locked(() => vault.put(USAGE_KEY, [])); }

  function addTokens(c: Config, t: string[], kind: UsageKind | undefined, model?: string, search = false) {
    return locked(async () => { const w = await load(c); w.tokens.push(...t); await vault.put(P.vault, w); if (kind) await log(kind, t.length, model, search); });
  }

  /** Unspent tokens, for an encrypted backup. */
  function snapshot(c: Config): Promise<Wallet> { return locked(async () => { const w = await load(c); return { issuerKey: w.issuerKey, tokens: [...w.tokens] }; }); }
  /** Adds tokens from a backup that are not here yet. Returns how many were added. */
  function importTokens(c: Config, t: string[]): Promise<number> {
    return locked(async () => {
      const w = await load(c);
      const have = new Set(w.tokens);
      const add = t.filter((x) => typeof x === 'string' && !have.has(x) && (have.add(x), true));
      if (add.length) { w.tokens.push(...add); await vault.put(P.vault, w); }
      return add.length;
    });
  }

  /** NIGHT-54b: removes these tokens from this device (credits moved to another device with a backup file).
   *  Returns how many were still here; tokens spent here since the backup are not counted. */
  function removeTokens(c: Config, t: string[]): Promise<number> {
    return locked(async () => {
      const w = await load(c);
      const gone = new Set(t);
      const keep = w.tokens.filter((x) => !gone.has(x));
      const n = w.tokens.length - keep.length;
      if (n) { w.tokens = keep; await vault.put(P.vault, w); }
      return n;
    });
  }

  /** quiet: an incognito message; the spend is not written to usage history (review 97c), so no time or model of it stays. */
  function take(c: Config, n: number, model?: string, quiet = false): Promise<string[]> {
    return locked(async () => {
      const w = await load(c);
      if (w.tokens.length < n) throw Object.assign(new Error('Not enough credits'), { code: 'no-credits' });
      const out = w.tokens.splice(0, n);
      await vault.put(P.vault, w);
      if (!quiet) await log('spend', n, model);
      return out;
    });
  }
  // U-refund: tokens of a request that got no answer. Whether the gateway received it is asked later, once per request,
  // naming one of its tokens only: a request spends all of its tokens or none.
  interface Doubt { tokens: string[]; quiet?: boolean; /** for the usage history; never for a quiet one */ model?: string; /** the web search part of a message (usage history) */ search?: true; /** ask about every token: the gateway said one was used before */ each?: boolean; /** issuer key of the tokens: after a key change they are void */ key?: string; /** may still be released until then (ms): "spent" is not the last word before */ until?: number }
  const DOUBT_KEY = P.vault + '-doubt';
  const fresh = new Map<string, number>(); // first token -> time it became doubtful (in this page only)

  /** Settles the credits of a request that failed: back at once when the gateway surely did not spend them, checked later
   *  when that is unknown. An answer that started (status 200) has spent them. */
  async function afterFailure(c: Config, tokens: string[], e: any, model?: string, quiet = false, until?: number, search = false): Promise<'back' | 'later' | 'spent'> {
    if (!tokens.length) return 'back';
    const k = creditsAfter(e);
    if (k === 'spent') return k;
    if (k === 'back') { await giveBack(c, tokens, model, quiet, search); return k; }
    fresh.set(tokens[0], Date.now());
    await locked(async () => vault.put(DOUBT_KEY, [...((await vault.get<Doubt[]>(DOUBT_KEY)) ?? []), { tokens, key: P.key(c), ...(quiet ? { quiet } : model ? { model, ...(search ? { search } : {}) } : {}), ...(until ? { until } : {}), ...(e?.status === 402 ? { each: true } : {}) }].slice(-200)));
    return 'later';
  }

  /** NIGHT-1d: some credits of a failed request wait to be asked about. */
  async function doubtOpen(): Promise<boolean> { return !!((await vault.get<Doubt[]>(DOUBT_KEY)) ?? []).length; }
  /** Asks about doubtful tokens and takes the unspent ones back. Returns how many came back. */
  async function checkDoubt(c: Config, wait = DOUBT_WAIT_MS): Promise<number> {
    const list = (await vault.get<Doubt[]>(DOUBT_KEY)) ?? [];
    const due = list.filter((d) => Date.now() - (fresh.get(d.tokens[0]) ?? 0) >= wait);
    if (!due.length) return 0;
    let n = 0;
    for (const d of due) {
      let back: string[] = [];
      try {
        if (d.key && d.key !== P.key(c)) { /* void since the issuer key changed: dropped below */ }
        else back = await unspentOf(ohttp(c), d.tokens, d.each);
      } catch { continue; } // still offline: asked again later
      if (!back.length && d.until && Date.now() < d.until) continue; // the gateway is still reading that answer: asked again
      // The entry is removed under the lock first; a second tab that settled it meanwhile finds nothing to add.
      const mine = await locked(async () => {
        const now = (await vault.get<Doubt[]>(DOUBT_KEY)) ?? [];
        const rest = now.filter((x) => x.tokens[0] !== d.tokens[0]);
        if (rest.length === now.length) return false;
        const w = await load(c);
        if (back.length) { w.tokens.push(...back); await vault.put(P.vault, w); if (!d.quiet) await log('refund', back.length, d.model, d.search); }
        await vault.put(DOUBT_KEY, rest);
        return true;
      });
      fresh.delete(d.tokens[0]);
      if (mine) n += back.length;
    }
    return n;
  }
  // U-codes: a credit code from r0's owner, claimed through the relay. The blinded requests are in the vault before
  // they are sent; a lost answer is asked for again (r0 answers the same requests again without using the code twice).
  interface CodeClaim { code: string; issuerKey: string; requests: string[]; saved: import('../../../attest/src/credits.ts').SavedPending[] }
  const CODE_KEY = P.vault + '-code';
  async function sendCode(c: Config, p: CodeClaim): Promise<{ n: number; credits?: number }> {
    const [{ codeCall }, { finalizeTokens }] = await Promise.all([import('../../../attest/src/codeCall.ts'), import('./tokenWork.ts')]);
    let r: { status: number; json: any };
    try { r = await codeCall(ohttp(c), p.code, p.requests); } catch { throw new Error('No complete answer from r0. Your code is asked for again when you open Account.'); }
    if (r.status === 400 && Number.isInteger(r.json?.credits)) { await vault.del(CODE_KEY); return { n: 0, credits: r.json.credits }; }
    if (r.status !== 200) { if (r.status < 500 && r.status !== 429) await vault.del(CODE_KEY); throw new Error(r.json?.error ?? 'The code did not work.'); }
    const t = await finalizeTokens(b64urlDecode(p.issuerKey), p.saved, r.json.responses.map((x: string) => b64urlDecode(x)), P.origin);
    await addTokens(c, t, 'code');
    await vault.del(CODE_KEY);
    return { n: t.length };
  }
  /** Claims a code; returns how many credits it gave. */
  function redeemCode(c: Config, code: string, onProgress?: (i: number) => void): Promise<number> {
    if (P.kind) return Promise.reject(new Error('Codes give Verified credits only.'));
    return oneAtATime('credits-code', async () => {
      const { normalCreditCode } = await import('../../../attest/src/codeCall.ts');
      if (normalCreditCode(code).length !== 26) throw new Error('This does not look like an r0 code (r0c- and 26 letters and digits).');
      const open = await vault.get<CodeClaim>(CODE_KEY);
      if (open && normalCreditCode(open.code) === normalCreditCode(code) && open.issuerKey === P.key(c)) return (await sendCode(c, open)).n;
      const claim = async (n: number) => {
        const pend = await prepare(c, n, onProgress);
        const p: CodeClaim = { code, issuerKey: P.key(c), requests: pend.map((x) => b64url(x.request)), saved: pend.map((x) => x.save()) };
        await vault.put(CODE_KEY, p);
        return sendCode(c, p);
      };
      const first = await claim(1); // the answer names how many credits the code gives; a one-credit code is used here
      return first.credits ? (await claim(first.credits)).n : first.n;
    });
  }
  /** A claim whose answer was lost: asked for again (Account calls it when it opens). */
  async function resumeCode(c: Config): Promise<number> {
    const open = await vault.get<CodeClaim>(CODE_KEY);
    return open && open.issuerKey === P.key(c) ? oneAtATime('credits-code', async () => (await sendCode(c, open)).n) : 0;
  }
  async function giveBack(c: Config, t: string[], model?: string, quiet = false, search = false) { await addTokens(c, t, quiet ? undefined : 'refund', model, search); }

  async function prepare(c: Config, n: number, onProgress?: (i: number) => void) {
    const pk = b64urlDecode(P.key(c));
    const { prepareTokens } = await import('./tokenWork.ts'); // U4: token libraries load when credits are made; U-tokenworker: in a worker
    return prepareTokens(pk, P.origin, n, onProgress);
  }

  // U-freeclaim: the gateway counts a claim before its answer arrives. The blinded requests are in the vault before they are
  // sent, so after a reload or a lost answer the same ones are sent again; the gateway signs an identical claim without
  // counting it twice, and the same blinded request can only ever give the same credit.
  interface FreeClaim { id: string; issuerKey: string; body: string; saved: import('../../../attest/src/credits.ts').SavedPending[] }
  const FREE_KEY = 'credits-free';
  /** A claim was sent (or was about to be) and its credits never arrived. */
  async function freeOpen(): Promise<boolean> { return !!(await vault.get<FreeClaim>(FREE_KEY)); }
  function claimFree(c: Config, n: number): Promise<number> {
    if (P.kind) return Promise.reject(new Error(P.kind === 'base' ? 'Mainnet credits are only bought, never free.' : 'Shielded credits are only bought, never free.'));
    return oneAtATime('credits-claim', async () => {
      let p = await vault.get<FreeClaim>(FREE_KEY);
      if (p && (p.issuerKey !== P.key(c) || (await load(c)).free === p.id)) p = undefined; // void, or added just before a crash
      if (!p) {
        const pend = await prepare(c, n);
        const requests = pend.map((x) => b64url(x.request));
        p = { id: requests[0], issuerKey: P.key(c), body: JSON.stringify({ requests }), saved: pend.map((x) => x.save()) };
        await vault.put(FREE_KEY, p);
      }
      const claim = p;
      let r: Response, j: any;
      try {
        r = await fetch(API + '/credits/free', { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' }, body: claim.body });
        j = await r.json();
      } catch { throw new Error('No complete answer from r0. Your free credits are asked for again on their own.'); }
      if (!r.ok) {
        if (r.status < 500) await vault.del(FREE_KEY); // refused: nothing of this claim is waiting
        throw Object.assign(new Error(withLocalReset(j?.error ?? 'could not get free credits')), { status: r.status }); // SA-sharedip: 429 = refused today
      }
      const { finalizeTokens } = await import('./tokenWork.ts');
      const tokens = await finalizeTokens(b64urlDecode(claim.issuerKey), claim.saved, j.responses.map((x: string) => b64urlDecode(x)))
        .catch(async (e) => { await vault.del(FREE_KEY); throw e; }); // a wrong signature does not get better by asking again
      await locked(async () => {
        const w = await load(c);
        if (w.free !== claim.id) { w.tokens.push(...tokens); w.free = claim.id; await vault.put(P.vault, w); await log('free', tokens.length); }
        await vault.del(FREE_KEY);
      });
      return tokens.length;
    });
  }

  /** Buys a pack with USDC on Base Sepolia via x402. The payment wallet (lib/wallet.ts) signs an EIP-3009 authorization. */
  interface PendingBuy { pack: string; credits: number; issuerKey: string; header: string; body: string; saved: import('../../../attest/src/credits.ts').SavedPending[]; at: string; /** NIGHT-2ag: seconds the wallet took to sign */ signS?: number }
  const BUY_KEY = P.vault + '-buying';
  /** Every open purchase: two tabs can each have one. (A single object is the format of 2026-12-21, 08:24 UTC.) */
  const buys = async (): Promise<PendingBuy[]> => { const x = await vault.get<PendingBuy | PendingBuy[]>(BUY_KEY); return x ? [x].flat() : []; };
  /** Removes this purchase only; false when it was already settled elsewhere. Call it under the credits lock. */
  async function dropBuy(p: PendingBuy): Promise<boolean> {
    const all = await buys(), rest = all.filter((x) => x.header !== p.header);
    if (rest.length) await vault.put(BUY_KEY, rest); else await vault.del(BUY_KEY);
    return rest.length < all.length;
  }

  /** Sends the signed payment and turns the answer into credits. The purchase is in the vault before it is sent, so a
   *  closed tab or a lost answer costs nothing: it is asked for again (the gateway answers a settled purchase again). */
  async function finishBuy(c: Config, p: PendingBuy, first = false): Promise<{ credits: number; tx?: string }> {
    const pending = (why: string) => new Error(`Your purchase is not confirmed yet (${why}). It is asked for again on its own; no new payment is made meanwhile.`);
    // U-buyrelay: through the relay, so r0's gateway sees the wallet that pays but not this device's address.
    const { buyCall } = await import('../../../attest/src/buyCall.ts');
    const r = await buyCall(ohttp(c), p.pack, p.body, p.header, P.kind).catch(() => { throw pending('no complete answer from r0'); });
    const j = r.json;
    if (!r.ok) {
      const why = String(j.error ?? 'payment failed');
      if (purchaseOver(r.status, why, first, Date.parse(p.at))) { await locked(() => dropBuy(p)); const { plainBuyError } = await import('./buyError.ts'); throw Object.assign(new Error(plainBuyError(why, P.kind === 'base' ? 'main' : 'test', p.signS)), { dropped: true }); }
      throw pending(why);
    }
    const { finalizeTokens } = await import('./tokenWork.ts');
    const tokens = await finalizeTokens(b64urlDecode(p.issuerKey), p.saved, j.responses.map((x: string) => b64urlDecode(x)), P.origin);
    await locked(async () => {
      if (!(await buys()).some((x) => x.header === p.header)) return; // another tab finished it
      const w = await load(c), have = new Set(w.tokens), add = tokens.filter((t) => !have.has(t)); // already there after a crash right here
      w.tokens.push(...add); await vault.put(P.vault, w); await log('buy', add.length);
      await dropBuy(p);
    });
    return { credits: p.credits, tx: j.tx };
  }
  /** Finishes purchases that were interrupted. Undefined when there are none. An error marked `dropped` means the
   *  purchase is over without a payment. */
  async function resumeBuy(c: Config): Promise<{ credits: number; tx?: string } | undefined> {
    if (!(await buys()).length) return undefined;
    return oneAtATime(P.vault + '-buy', async () => {
      let got: { credits: number; tx?: string } | undefined, err: any;
      for (const p of await buys()) {
        if (p.issuerKey !== P.key(c)) continue;
        try { const r = await finishBuy(c, p); got = got ? { ...r, credits: got.credits + r.credits } : r; } catch (e: any) { if (!err || err.dropped) err = e; }
      }
      if (!got && err) throw err;
      return got;
    });
  }

  async function buy(c: Config, packId: string, onProgress?: (msg: string) => void): Promise<{ credits: number; tx?: string }> {
    const main = P.kind === 'base', unit = main ? 'USDC' : 'test USDC';
    const pack = (main ? c.main2?.packs ?? [] : c.packs).find((p) => p.id === packId)!;
    if (!P.key(c)) throw new Error(main ? 'Credits for real USDC on Base are not on sale right now. Nothing was paid.' : 'Shielded credits are not on sale right now: Shielded models are not switched on. Nothing was paid.');
    if (!pack) throw new Error(`Unknown pack ${packId}. Nothing was paid.`);
    { const off = (await import('./deviceClock.ts')).payClockRefusal(); if (off) throw new Error(off); } // NIGHT-2ag: a clock minutes off, before any wallet or request
    const have = await getWallet();
    if (main) { const no = mainnetPayRefusal(have); if (no) throw new Error(no); } // MAIN2-c: before any request
    // MAIN2-c: the wallet is on the right account and on Base before r0 is asked or credits are prepared
    const early = main ? await (async () => {
      const w = have ?? (await connectWallet().catch(() => { throw new Error('Connect a browser wallet (Base) in Account to pay with USDC. Nothing was paid.'); }));
      return { w, signer: await x402Signer(w, 'main') };
    })() : undefined;
    if ((have?.kind === 'smart' || (have?.kind === 'browser' && have.via === 'base')) && !c.smartPay) throw new Error(SMART_PAY_OFF); // refuse before any request
    const before = await resumeBuy(c).catch((e) => { if (e.dropped) return undefined; throw e; }); // an interrupted purchase first: never pay twice for one
    if (before) return before;
    // NIGHT-1h: no payment wallet and no browser wallet to connect: say so now, before about 2 s of preparing credits
    if (!main && !have && !browserEth()) throw new Error(NO_PAY_WALLET);
    onProgress?.('Preparing blinded credits…');
    const pend = await prepare(c, pack.credits, (i) => onProgress?.(`Preparing blinded credits ${i}/${pack.credits}…`));
    const body = JSON.stringify({ requests: pend.map((p) => b64url(p.request)) });
    const { buyCall } = await import('../../../attest/src/buyCall.ts');
    const r1 = await buyCall(ohttp(c), packId, body, undefined, P.kind);
    if (main && r1.status === 404) throw new Error('This r0 server does not sell credits for real USDC right now. Nothing was paid.');
    if (r1.status !== 402) throw new Error(r1.json?.error ?? 'unexpected response');
    const { x402Client } = await import('@x402/core/client');
    const { decodePaymentRequiredHeader, encodePaymentSignatureHeader } = await import('@x402/core/http');
    const { ExactEvmScheme } = await import('@x402/evm/exact/client');
    // P4: the payment wallet chosen in Account (created here, imported, or a connected browser wallet). Without one, a
    // browser wallet is connected on the spot, as before.
    const w = early?.w ?? (await getWallet()) ?? (await connectWallet().catch(() => { throw new Error(NO_PAY_WALLET); }));
    const signer = early?.signer ?? await x402Signer(w);
    const client = new x402Client().register(main ? 'eip155:8453' : 'eip155:84532', new ExactEvmScheme(signer as any));
    const pr = decodePaymentRequiredHeader(r1.paymentRequired!);
    checkPaymentRequest(pr, packId, new URL(API, location.href).hostname, P.kind === 'base' ? 'main' : 'test');
    if (pack.credits !== PACK_PRICES[packId].credits) throw new Error('the pack does not hold the number of credits this app knows; nothing was signed');
    onProgress?.(w.kind === 'local' ? `Signing the payment of ${pack.price} ${unit} with your wallet…` : w.kind === 'smart' ? `Confirm the payment of ${pack.price} ${unit} with your passkey…` : `Approve the payment of ${pack.price} ${unit} in your wallet…`);
    // FIX-wallet4100: a browser wallet's refusal in one plain sentence; on 4100 the permission is asked again and the
    // user taps again (a payment is never retried by itself)
    const signStart = performance.now();
    const payload = await client.createPaymentPayload(pr).catch(async (e) => {
      if (w.kind !== 'browser' || w.via === 'base') throw e;
      const { afterTxError } = await import('./walletAsk.ts');
      throw await afterTxError(browserEth(), e, 'The wallet did not sign the payment');
    });
    onProgress?.(main ? 'Settling payment on Base…' : 'Settling payment on Base Sepolia…');
    const p: PendingBuy = { pack: packId, credits: pack.credits, issuerKey: P.key(c), header: encodePaymentSignatureHeader(payload), body, saved: pend.map((x) => x.save()), at: new Date().toISOString(), signS: Math.round((performance.now() - signStart) / 1000) };
    await locked(async () => vault.put(BUY_KEY, [...(await buys()), p]));
    return oneAtATime(P.vault + '-buy', () => finishBuy(c, p, true));
  }
  return { balance, usage, clearUsage, snapshot, importTokens, removeTokens, take, afterFailure, checkDoubt, doubtOpen, giveBack, freeOpen, claimFree, resumeBuy, buy, redeemCode, resumeCode };
}

/** The Verified pocket (free, test-bought and code credits). */
export const verified = pocket(VERIFIED);
export const { balance, usage, clearUsage, snapshot, importTokens, removeTokens, take, afterFailure, checkDoubt, doubtOpen, giveBack, freeOpen, claimFree, resumeBuy, buy, redeemCode, resumeCode } = verified;
/** S1f: bought Shielded credits. Shielded models accept only these; the free tier never gives them. */
export const shielded = pocket(SHIELDED);
/** MAIN2 (off): buying needs a mainnet wallet signer (MAIN2-c); balance and spending work like the others. */
export const mainnet = pocket(BASE);
export type Purse = ReturnType<typeof pocket>;

/** MAIN2-c: which balance a Verified message spends. One request spends credits of one key only, so a message is paid
 *  from one pocket: free, code and test-bought credits first; credits bought with real USDC on Base only when those do
 *  not cover the message (and only while mainnet purchases are open). Pure. */
export function pickPurse(verifiedHave: number, mainHave: number, need: number, mainOpen: boolean): 'verified' | 'base' {
  return mainOpen && verifiedHave < need && mainHave >= need ? 'base' : 'verified';
}
/** Credits a Verified message can spend: the Verified pocket, plus mainnet credits while mainnet purchases are open. */
export async function spendable(c: Config): Promise<number> {
  return (await verified.balance(c)) + (c.main2?.key ? await mainnet.balance(c) : 0);
}
/** The pocket for a message of `need` credits (pickPurse); without enough anywhere, the Verified pocket (it says so). */
export async function purseFor(c: Config, need: number): Promise<Purse> {
  if (!c.main2?.key) return verified;
  const [v, m] = await Promise.all([verified.balance(c), mainnet.balance(c)]);
  return pickPurse(v, m, need, true) === 'base' ? mainnet : verified;
}
export const POCKETS = { VERIFIED, SHIELDED, BASE };
