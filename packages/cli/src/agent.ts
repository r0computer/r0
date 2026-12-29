// W6: Agent API. `r0 serve` runs an OpenAI-compatible endpoint on the agent's own machine (127.0.0.1). Each call is
// handled by r0's client SDK on that machine: it checks the model's enclave and r0's public key log, encrypts the
// conversation to the enclave's key and sends it through the OHTTP relay, so r0's servers never see it in readable
// form. Answers carry an r0 receipt. Payment: blind credits bought with x402 (USDC, Base Sepolia only) from the
// agent's own wallet key, in the smallest pack, and spent per call; r0 signs the credits without seeing them, so a
// payment cannot be linked to the calls it pays for.
// Nothing here signs or sends transactions other than the agent's own x402 USDC authorization for a credit pack.
import type { ChatMessage, Sampling } from '../../attest/src/client.ts';
import { checkPaymentRequest, PACK_PRICES } from '../../attest/src/payCheck.ts';
import { chat, sendable, config, relayOpts, verifyKeyLog, DEFAULT_API, type Options } from './sdk.ts';
import { ohttpJson } from '../../attest/src/client.ts';
import { readTools, readToolChoice, readToolCalls } from '../../attest/src/toolCalls.ts';
import { creditsAfter, unspentOf, purchaseOver, DOUBT_WAIT_MS } from '../../attest/src/creditSettle.ts';
import { buyCall } from '../../attest/src/buyCall.ts';
import { decodeToken, spentId, tokenKeyId, issuerKeyId, type SavedPending } from '../../attest/src/credits.ts';
import { stallFetch, StalledError } from './stallFetch.ts';
import { SHIELDED_PREFIX, SHIELDED_LABEL, programTickets, shieldedCompletion, type ShieldedSetup } from './shieldedClient.ts';

export const MAX_BODY = 2_000_000;
export const MAX_MESSAGES = 200;
const NETWORK = 'eip155:84532';

export interface TokenSource { take(n: number): Promise<string[]>; left(): number; /** the tokens of a request that failed, with its error */ failed?(tokens: string[], e: unknown): void }
/** A signed purchase, written down before it is sent, so a lost answer does not lose the credits. */
interface Buying { pack: string; credits: number; issuerKey: string; header: string; body: string; saved: SavedPending[]; at: number; /** MAIN2-c: paid with real USDC on Base */ net?: 'base' }
interface Doubt { tokens: string[]; at: number; each?: boolean }

/** Where unspent credits are written down, as text (for example a localStorage entry in a web page). Whoever can read it
 *  can spend them. `lock` keeps other programs out while `fn` reads and writes. */
export interface CreditsStore { load(): string | null | undefined; save(text: string): void; lock?<T>(fn: () => T): T }
/** The wallet that pays: a viem account, or anything with an address that signs typed data (asked once per pack). */
export interface Payer { address: `0x${string}`; signTypedData(m: any): Promise<`0x${string}`> }

/** NIGHT-54d: a credits file that cannot be written (a container whose home does not exist or is not this user's, a
 *  read-only file system, a CI job) gave only Node's 'EACCES: permission denied, mkdir ...' on every call. */
export const CREDITS_FILE_CODE = 'credits_file_not_writable';
const NOT_WRITABLE = ['EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ENOTDIR'];
export function creditsFileError(e: any, file: string): any {
  if (!NOT_WRITABLE.includes(e?.code)) return e;
  const why = e.code === 'EROFS' ? 'the file system is read-only' : e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 'its folder cannot be made there' : 'this program has no permission there';
  return Object.assign(new Error(`r0 cannot write the credits file ${file} (${why}), as often in containers and CI jobs. Nothing was sent. Name a credits file in a folder this program can write and that is kept between runs, such as a mounted volume (SDK: creditsFile; r0 CLI: --pool FILE; r0 code: --credits-file FILE). In the SDK, creditsFile: false keeps credits in memory only: unspent ones, also those claimed from a code, are lost when the program ends`), { code: CREDITS_FILE_CODE, cause: e });
}
/** Makes the folder of a credits file (mode 700), or throws creditsFileError. */
export function creditsDir(fs: typeof import('node:fs'), file: string, dir = file.replace(/[\\/][^\\/]*$/, '') || '.') {
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch (e) { throw creditsFileError(e, file); }
}

/** A private file (mode 600) as a credits store. Several programs may share it: each change is made under a lock file,
 *  on what the file holds then, and replaces the file in one step. */
export const fileStore = (file: string, fs: typeof import('node:fs')): CreditsStore => ({
  load: () => { try { return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined; } catch (e) { throw creditsFileError(e, file); } },
  save: (text) => { const tmp = `${file}.${process.pid}.tmp`; try { fs.writeFileSync(tmp, text, { mode: 0o600 }); fs.chmodSync(tmp, 0o600); fs.renameSync(tmp, file); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* none made */ } throw creditsFileError(e, file); } },
  lock: (fn) => {
    const l = file + '.lock', end = Date.now() + 5000;
    for (;;) {
      try { fs.closeSync(fs.openSync(l, 'wx', 0o600)); break; } catch (e: any) {
        if (e?.code !== 'EEXIST') throw creditsFileError(e, file);
        // left behind by a program that was killed: a change takes milliseconds
        try { if (Date.now() - fs.statSync(l).mtimeMs > 10_000) { fs.rmSync(l, { force: true }); continue; } } catch { continue; }
        if (Date.now() > end) throw new Error(`the credits file is in use by another program (${l})`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
    try { return fn(); } finally { fs.rmSync(l, { force: true }); }
  },
});

interface PoolState { tokens: string[]; doubt: Doubt[]; buying: Buying[]; /** ids of credits that were handed in (addNew), so a credit listed in a settings file is taken in once, also after it is spent */ seen: string[]; /** credits a gateway refused as not its own (bad signature): set aside, never sent again */ refused?: string[] }
function parsePool(text: string | null | undefined): PoolState {
  if (!text) return { tokens: [], doubt: [], buying: [], seen: [], refused: [] };
  let j: any;
  try { j = JSON.parse(text); if (!j || typeof j !== 'object') throw new Error(); } catch { throw new Error('the saved credits cannot be read (damaged file or entry); it was left as it is. Move it away to start with none'); }
  const str = (x: unknown): x is string => typeof x === 'string', list = (x: unknown): any[] => (Array.isArray(x) ? x : x ? [x] : []);
  return { tokens: list(j.tokens).filter(str), doubt: list(j.doubt).filter((d) => Array.isArray(d?.tokens) && d.tokens.length && d.tokens.every(str)), buying: list(j.buying).filter((b) => typeof b?.header === 'string'), seen: list(j.seen).filter(str), refused: list(j.refused).filter(str) };
}

/** A credit pool kept in memory and, if a file or store is given, there instead, so unspent credits survive a restart.
 *  Nothing is remembered from an earlier read: another program may have spent or bought meanwhile.
 *  Credits are bearer tokens: anyone who has the file can spend them. */
export class TokenPool {
  private store?: CreditsStore;
  private mem: PoolState = { tokens: [], doubt: [], buying: [], seen: [], refused: [] };
  constructor(at?: string | CreditsStore, fs?: typeof import('node:fs')) { this.store = typeof at === 'string' ? (fs ? fileStore(at, fs) : undefined) : at; }
  private read(): PoolState { return this.store ? parsePool(this.store.load()) : this.mem; }
  private change<T>(fn: (s: PoolState) => T): T {
    const store = this.store;
    if (!store) return fn(this.mem);
    const run = () => { const s = parsePool(store.load()), out = fn(s); store.save(JSON.stringify({ tokens: s.tokens, ...(s.doubt.length ? { doubt: s.doubt } : {}), ...(s.buying.length ? { buying: s.buying } : {}), ...(s.seen.length ? { seen: s.seen } : {}), ...(s.refused?.length ? { refused: s.refused } : {}) })); return out; };
    return store.lock ? store.lock(run) : run();
  }
  /** tokens of requests without an answer: kept until the gateway says whether they were spent */
  get doubt() { return this.read().doubt; }
  /** purchases signed and sent, whose credits are not here yet */
  get buying() { return this.read().buying; }
  /** Credits left; with `issuer` (issuerKeyId of a gateway's key) only those that gateway signed. A credits file may
   *  hold credits of several r0 servers (a local demo, a self-hosted gateway): each is spent only where it came from. */
  left(issuer?: string) { const t = this.read().tokens; return issuer ? t.filter((x) => tokenKeyId(x) === issuer).length : t.length; }
  add(t: string[]) { this.change((s) => { const have = new Set(s.tokens); s.tokens.push(...t.filter((x) => !have.has(x))); }); }
  /** Takes in credits from outside, each one once for this store. Returns how many were new. */
  addNew(t: string[]): number {
    const ids = t.map((x) => { try { decodeToken(x); return spentId(x); } catch { throw new Error('one of the credits given is not an r0 credit; none was added'); } });
    return this.change((s) => {
      const seen = new Set([...s.seen, ...s.tokens.map(spentId)]), add = t.filter((_, i) => !seen.has(ids[i]) && !!seen.add(ids[i]));
      s.tokens.push(...add); s.seen = [...new Set([...s.seen, ...ids])]; return add.length;
    });
  }
  take(n: number, issuer?: string) {
    if (this.left(issuer) < n) return undefined;
    return this.change((s) => {
      if (!issuer) return s.tokens.length < n ? undefined : s.tokens.splice(0, n);
      const mine = s.tokens.filter((x) => tokenKeyId(x) === issuer).slice(0, n);
      if (mine.length < n) return undefined;
      const out = new Set(mine); s.tokens = s.tokens.filter((x) => !out.has(x)); return mine;
    });
  }
  seenHas(id: string) { return this.read().seen.includes(id); }
  markSeen(id: string) { this.change((s) => { if (!s.seen.includes(id)) s.seen.push(id); }); }
  startBuy(b: Buying) { this.change((s) => { s.buying.push(b); }); }
  /** Ends a purchase, once: when another program has already booked its credits, they are not added again. */
  endBuy(b: Buying, got: string[] = []) { this.change((s) => { const i = s.buying.findIndex((x) => x.header === b.header); if (i >= 0) { s.buying.splice(i, 1); s.tokens.push(...got); } }); }
  /** Keeps what a failed request did not spend: at once when that is certain, else after asking (settleDoubt). */
  failed(tokens: string[], e: any) {
    // The gateway's signature check failed: asking whether they were spent would only bring them back to fail again.
    if (notOurs(e)) { this.change((s) => { s.refused = [...new Set([...(s.refused ?? []), ...tokens])]; }); return; }
    const k = creditsAfter(e);
    if (k === 'back') this.add(tokens);
    else if (k === 'ask') this.change((s) => { s.doubt.push({ tokens, at: Date.now(), ...(e?.status === 402 ? { each: true } : {}) }); });
  }
  /** Asks the gateway about requests without an answer, once they are old enough. Returns how many tokens came back. */
  async settleDoubt(o: Options, wait = DOUBT_WAIT_MS): Promise<number> {
    const due = this.doubt.filter((d) => !(Date.now() - d.at < wait));
    if (!due.length) return 0;
    let n = 0;
    try {
      const relay = relayOpts(o, await config(o));
      for (const d of due) {
        const back = await unspentOf(relay, d.tokens, d.each);
        n += this.change((s) => {
          const i = s.doubt.findIndex((x) => x.tokens[0] === d.tokens[0]);
          if (i < 0) return 0; // another call or program settled it meanwhile
          s.doubt.splice(i, 1); s.tokens.push(...back); return back.length;
        });
      }
    } catch { /* not reachable: asked again with the next call */ }
    return n;
  }
}

/** The gateway's answer when a credit was not signed by its key (or is damaged). */
export const notOurs = (e: any): boolean => e?.status === 402 && /^(invalid token|malformed token|wrong challenge)$/.test(String(e?.message ?? ''));
export const NOT_OURS_TEXT = 'r0 did not accept the credits sent: they were not signed by this r0 server\'s key (perhaps credits from another r0 server, such as a local demo or a self-hosted gateway, in the same credits file). Nothing was charged; those credits were set aside under "refused" in the credits file and are not sent again';

/** The key id of the issuer that signs this gateway's credits, from its configuration, kept for 10 minutes. Undefined
 *  for a gateway that does not name one: then the pool is not split. */
function issuerOf(o: Options, main = false) {
  let at = 0, p: Promise<string | undefined> | undefined;
  return () => {
    if (!p || Date.now() - at > 600_000) { at = Date.now(); p = config(o).then((c: any) => { const k = main ? c?.main2?.key : c?.issuerKey; return typeof k === 'string' && k ? issuerKeyId(k) : undefined; }); p.catch(() => { p = undefined; }); }
    return p;
  };
}
const otherNote = (pool: TokenPool, issuer?: string) => { const o = issuer ? pool.left() - pool.left(issuer) : 0; return o ? ` (${o} more in the credits file belong to another r0 server and are kept for it)` : ''; };

/** Spends the credits a pool holds and never buys: for a machine that should not have a wallet key. */
export const savedCredits = (o: Options & { pool: TokenPool }): TokenSource => {
  const issuer = issuerOf(o);
  let last: string | undefined;
  return {
    left: () => o.pool.left(last),
    failed: (t, e) => o.pool.failed(t, e),
    async take(n) {
      await o.pool.settleDoubt(o);
      const id = (last = await issuer()), t = o.pool.take(n, id), have = o.pool.left(id);
      if (!t) throw noCredits(`this needs ${n} credit${n === 1 ? '' : 's'} and ${have} ${have === 1 ? 'is' : 'are'} left for this r0 server${otherNote(o.pool, id)}; nothing was sent and nothing is bought without a wallet`);
      return t;
    },
  };
};

/** NIGHT-54c: why r0 refused a credit code, said on every call that needs it. A used code is most often one claimed on
 *  another computer (the same R0_CODE in both shells): its credits are in that computer's credits file. */
export const CODE_REFUSED = {
  used: 'This code was already used, on this computer or another one. The credits it gave stay in the credits file where it was claimed (~/.r0/sdk-credits.json on that computer, unless another file was named): move that file here to spend them here',
  expired: 'This code has expired.',
  unknown: 'This code is not known or no longer valid.',
} as const;

/** U-codes: credits from a code the owner of r0 made (createR0({ code }) / R0_CODE). The code is claimed once, through
 *  the relay, when the credits file has too few; the claim is written down before it is sent, so a lost answer is asked
 *  for again. The credits are ordinary blind credits: r0 cannot tell later that they came from a code. */
export function codeCredits(o: Options & { code: string; pool: TokenPool }): TokenSource {
  const base = savedCredits(o);
  let claiming: Promise<void> | undefined;
  async function claim() {
    const [{ prepareToken, finalizeSaved }, { b64url, b64urlDecode, bytesToHex }, { codeCall, normalCreditCode }, { sha256 }] = await Promise.all([
      import('../../attest/src/credits.ts'), import('../../attest/src/bytes.ts'), import('../../attest/src/codeCall.ts'), import('@noble/hashes/sha2.js')]);
    const mark = 'code:' + bytesToHex(sha256(new TextEncoder().encode(normalCreditCode(o.code)))).slice(0, 32);
    // NIGHT-54c: a code r0 refused says why on every later call too (it only said it once, then 'nothing is bought without a wallet').
    if (o.pool.seenHas(mark)) { const w = (['used', 'expired', 'unknown'] as const).find((x) => o.pool.seenHas(`${mark}:${x}`)); if (w) throw new Error(CODE_REFUSED[w]); return; }
    const refused = (status: number, j: any) => {
      if (status !== 410 && status !== 403) return;
      o.pool.markSeen(mark);
      const w = status === 410 ? (j?.code === 'used' ? 'used' : 'expired') : j?.code === 'unknown' ? 'unknown' : undefined;
      if (w) { o.pool.markSeen(`${mark}:${w}`); throw new Error(CODE_REFUSED[w]); }
    };
    const cfg: any = await config(o), relay = relayOpts(o, cfg);
    const send = async (b: Buying) => {
      const r = await codeCall(relay, o.code, JSON.parse(b.body)).catch(() => { throw new Error('the code was sent but no complete answer came from r0; it is asked for again with the next call'); });
      if (r.status !== 200) { if (r.status === 410 || r.status === 403) { o.pool.endBuy(b); refused(r.status, r.json); } throw new Error(String(r.json?.error ?? `code refused (${r.status})`)); }
      o.pool.endBuy(b, await finalizeSaved(b64urlDecode(b.issuerKey), b.saved, r.json.responses.map((x: string) => b64urlDecode(x))));
      o.pool.markSeen(mark);
    };
    const open = o.pool.buying.find((b) => b.pack === 'code' && b.header === mark);
    if (open) return send(open);
    const kl = await verifyKeyLog({ api: o.api, fetchImpl: o.fetchImpl, relayUrl: o.relayUrl, plainOhttp: o.plainOhttp, tlsProbe: o.tlsProbe, savedConfig: o.savedConfig, config: cfg });
    if (!kl.ok) throw new Error("the code was not used: the key that signs credits did not pass the check against r0's public key log");
    // One request first: the answer names how many credits the code gives (nothing is used by a wrong count).
    const one = await prepareToken(b64urlDecode(cfg.issuerKey));
    const ob: Buying = { pack: 'code', credits: 1, issuerKey: cfg.issuerKey, header: mark, body: JSON.stringify([b64url(one.request)]), saved: [one.save()], at: Date.now() };
    o.pool.startBuy(ob); // a code worth one credit is used by this request itself
    const probe = await codeCall(relay, o.code, JSON.parse(ob.body)).catch((e) => { throw new Error(`no complete answer from r0 (${e?.message ?? e}); asked again with the next call`); });
    if (probe.status === 200) { o.pool.endBuy(ob, [await one.finalize(b64urlDecode(probe.json.responses[0]))]); o.pool.markSeen(mark); return; }
    o.pool.endBuy(ob);
    if (probe.status !== 400 || !Number.isInteger(probe.json?.credits)) { refused(probe.status, probe.json); throw new Error(String(probe.json?.error ?? `code refused (${probe.status})`)); }
    const pend = await Promise.all(Array.from({ length: probe.json.credits as number }, () => prepareToken(b64urlDecode(cfg.issuerKey))));
    const b: Buying = { pack: 'code', credits: pend.length, issuerKey: cfg.issuerKey, header: mark, body: JSON.stringify(pend.map((t) => b64url(t.request))), saved: pend.map((t) => t.save()), at: Date.now() };
    o.pool.startBuy(b); // written down before it is sent
    await send(b);
  }
  return {
    left: base.left, failed: base.failed,
    async take(n) {
      try { return await base.take(n); } catch (e) {
        claiming ??= claim().finally(() => { claiming = undefined; });
        try { await claiming; } catch (c: any) { if (c?.code === CREDITS_FILE_CODE) throw c; throw Object.assign(new Error(`${(e as Error).message}; the code gave no credits: ${c.message}`), (e as any)?.code ? { code: (e as any).code } : {}); }
        return base.take(n);
      }
    },
  };
}

/** MAIN2-c: credits bought with real USDC on Base are signed for this origin (= the gateway's MAIN2_ORIGIN). */
export const MAIN_CREDIT_ORIGIN = ['credits-base.r0.computer'];
export const MAIN_NETWORK_ID = 'eip155:8453';

/** Buys a pack of blind credits with x402 from `privateKey` or `wallet` when the pool runs low. Base Sepolia test USDC
 *  by default; `network: 'base'` (MAIN2-c): real USDC on Base mainnet, only while r0 sells it (its config carries main2),
 *  with r0's mainnet credit key checked against the key log and the payee pinned in this code. Those credits are spent
 *  only by this setting and kept apart in the credits file (their own key). */
export function x402Credits(o: Options & { privateKey?: `0x${string}`; wallet?: Payer; pack?: string; pool: TokenPool; rpc?: string; rpcBase?: string; network?: 'base-sepolia' | 'base'; onBuy?: (credits: number, tx?: string) => void }): TokenSource {
  let buying: Promise<void> | undefined, last: string | undefined;
  const main = o.network === 'base', net = main ? 'base' as const : undefined;
  const api = o.api ?? DEFAULT_API, f = o.fetchImpl ?? fetch, issuer = issuerOf(o, main);
  /** Sends the signed payment. The purchase stays in the pool file until its credits are there or it is surely unpaid. */
  async function finish(b: Buying, first: boolean): Promise<boolean> {
    const pending = (why: string) => new Error(`the purchase is not confirmed yet (${why}); it is asked for again with the next call, and no new payment is made meanwhile`);
    // Through the relay (U-buyrelay): r0's gateway sees the wallet that pays but not this computer's address.
    const r = await config(o).then((c) => buyCall(relayOpts(o, c), b.pack, b.body, b.header, b.net)).catch(() => { throw pending('no complete answer from r0'); });
    const j = r.json;
    if (!r.ok) {
      const why = String(j.error ?? r.status);
      if (!purchaseOver(r.status, why, first, b.at)) throw pending(why);
      o.pool.endBuy(b);
      if (first) throw new Error(`payment failed: ${why}`);
      return false;
    }
    const [{ finalizeSaved }, { b64urlDecode }] = await Promise.all([import('../../attest/src/credits.ts'), import('../../attest/src/bytes.ts')]);
    const got = await finalizeSaved(b64urlDecode(b.issuerKey), b.saved, j.responses.map((x: string) => b64urlDecode(x)));
    o.pool.endBuy(b, got);
    o.onBuy?.(b.credits, j.tx);
    return true;
  }
  async function buy() {
    if (!o.privateKey && !o.wallet) throw noCredits(`no credits left for this r0 server${otherNote(o.pool, last ?? '')}; nothing was sent and nothing is bought without a wallet`); // NIGHT-4n: was a crash (reading 'slice')
    for (const b of o.pool.buying) if (b.pack !== 'code' && b.net === net && await finish(b, false)) return; // an interrupted purchase first: never pay twice for one
    const [{ prepareToken }, { b64url, b64urlDecode }, pay] = await Promise.all([
      import('../../attest/src/credits.ts'), import('../../attest/src/bytes.ts'), import('./payDeps.ts')]);
    const { x402Client, ExactEvmScheme, privateKeyToAccount, base, baseSepolia } = pay, http = pay, viem = pay;
    // The credits are signed with the key in this configuration. A key made for one buyer would let r0 recognise the
    // credits later, so it must be in the public key log, like for a message, before anything is paid.
    const cfg: any = await config(o);
    if (main && !(typeof cfg?.main2?.key === 'string' && cfg.main2.key)) throw new Error('nothing was paid: this r0 server does not sell credits for real USDC on Base right now');
    const key: string = main ? cfg.main2.key : cfg.issuerKey;
    const kl = await verifyKeyLog({ api: o.api, fetchImpl: o.fetchImpl, relayUrl: o.relayUrl, plainOhttp: o.plainOhttp, tlsProbe: o.tlsProbe, savedConfig: o.savedConfig, config: cfg,
      ...(main ? { extraUses: [{ kind: 'main2-credit-key' as const, value: key, label: 'mainnet credit key', required: true, newest: { level: 'fail' as const, graceMs: 24 * 3600_000 } }] } : {}) });
    if (!kl.ok) throw new Error('nothing was paid: the key that signs credits did not pass the check against r0\'s public key log');
    // Through the relay as well: a direct request just before the purchase would show r0 the address that is about to buy.
    const pl = await ohttpJson(relayOpts(o, cfg), 'GET', main ? '/credits/base/packs' : '/credits/packs'), packs: any = pl.data;
    if (pl.status !== 200 || !Array.isArray(packs?.packs)) throw new Error(`nothing was paid: r0's price list did not load (status ${pl.status})`);
    const want = main ? MAIN_NETWORK_ID : NETWORK;
    if (packs.network !== want) throw new Error(`r0 offers payment on ${packs.network}; this setting pays on ${main ? 'Base' : 'Base Sepolia'} (${want}) only`);
    const pack = packs.packs.find((x: any) => x.id === (o.pack ?? 'p100'));
    if (!pack || pack.credits !== PACK_PRICES[pack.id]?.credits) throw new Error(`no credit pack ${o.pack ?? 'p100'} as this client knows it`);
    const pend = await Promise.all(Array.from({ length: pack.credits }, () => main ? prepareToken(b64urlDecode(key), MAIN_CREDIT_ORIGIN) : prepareToken(b64urlDecode(key))));
    const body = JSON.stringify({ requests: pend.map((t) => b64url(t.request)) });
    const r1 = await buyCall(relayOpts(o, cfg), pack.id, body, undefined, net);
    if (main && r1.status === 404) throw new Error('nothing was paid: this r0 server does not sell credits for real USDC on Base right now');
    if (r1.status !== 402) throw new Error(`expected a payment request, got ${r1.status}`);
    const pr = http.decodePaymentRequiredHeader(r1.paymentRequired!);
    checkPaymentRequest(pr, pack.id, new URL(api, 'http://local').hostname, main ? 'main' : 'test');
    const account: Payer = o.wallet ?? privateKeyToAccount(o.privateKey!);
    const pub = viem.createPublicClient({ chain: main ? base : baseSepolia, transport: viem.http(main ? o.rpcBase ?? 'https://mainnet.base.org' : o.rpc ?? 'https://sepolia.base.org') });
    const signer = { address: account.address, signTypedData: (m: any) => account.signTypedData(m), readContract: (a: any) => pub.readContract(a) };
    const payload = await new x402Client().register(want as any, new ExactEvmScheme(signer as any)).createPaymentPayload(pr);
    const b: Buying = { pack: pack.id, credits: pack.credits, issuerKey: key, header: http.encodePaymentSignatureHeader(payload), body, saved: pend.map((t) => t.save()), at: Date.now(), ...(net ? { net } : {}) };
    o.pool.startBuy(b); // written down before it is sent
    await finish(b, true);
  }
  return {
    left: () => o.pool.left(last),
    failed: (t, e) => o.pool.failed(t, e),
    async take(n) {
      await o.pool.settleDoubt(o);
      const id = (last = await issuer());
      // Several calls at once share a purchase and may use it up, and a large message can need more than one pack.
      for (let i = 0; i < 25; i++) {
        const t = o.pool.take(n, id);
        if (t) return t;
        buying ??= buy().finally(() => { buying = undefined; });
        await buying;
      }
      throw new Error('not enough credits after buying a pack');
    },
  };
}

/** Settings that go to the model as they are, and the ones that would change the answer's form and are not there yet:
 *  those are refused, because a program that asked for them would misread the answer. */
function sampling(b: Record<string, unknown>): Sampling | string {
  const out: Record<string, unknown> = {};
  for (const [k, lo, hi] of [['temperature', 0, 2], ['top_p', 0, 1], ['presence_penalty', -2, 2], ['frequency_penalty', -2, 2]] as const) {
    const v = b[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'number' || !(v >= lo && v <= hi)) return `${k} must be a number from ${lo} to ${hi}`;
    out[k] = v;
  }
  if (b.seed !== undefined && b.seed !== null) { if (!Number.isSafeInteger(b.seed)) return 'seed must be a whole number'; out.seed = b.seed; }
  if (b.stop !== undefined && b.stop !== null) {
    const l = Array.isArray(b.stop) ? b.stop : [b.stop];
    if (l.length > 4 || !l.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 200)) return 'stop must be a text or up to 4 texts';
    if (l.length) out.stop = b.stop;
  }
  const some = (x: unknown) => x !== undefined && x !== null && x !== false && !(Array.isArray(x) && !x.length);
  if (some(b.functions) || some(b.function_call)) return 'functions is the old form of tool calls: use tools and tool_choice';
  if (some(b.tools)) {
    const t = readTools(b.tools);
    if (typeof t === 'string') return t;
    out.tools = t;
    if (some(b.tool_choice)) { const c = readToolChoice(b.tool_choice, t); if (!c) return 'tool_choice must be none, auto, required or one of the tools'; out.tool_choice = c; }
    if (typeof b.parallel_tool_calls === 'boolean') out.parallel_tool_calls = b.parallel_tool_calls;
  } else if (some(b.tool_choice) && b.tool_choice !== 'none' && b.tool_choice !== 'auto') return 'tool_choice needs tools';
  if (some(b.response_format)) {
    const r = b.response_format as any;
    if (r.type === 'json_object') out.response_format = { type: 'json_object' };
    else if (r.type === 'json_schema' && r.json_schema && typeof r.json_schema === 'object' && r.json_schema.schema) out.response_format = { type: 'json_schema', json_schema: r.json_schema };
    else if (r.type !== 'text') return 'response_format must be text, json_object or json_schema with a schema';
  }
  if (some(b.logprobs)) return 'logprobs are not supported yet';
  return out as Sampling;
}

/** An error as a sentence. A lost connection reaches a program as "fetch failed" or "terminated", in Node and in browsers
 *  alike, and says nothing about what to do. It can also break after the request went out, so this never says "not sent". */
export function plainError(e: any): string {
  const m = String(e?.message ?? '').trim();
  if (e instanceof StalledError || (e?.code === 'stalled' && e?.name === 'StalledError')) return m;
  if (notOurs(e)) return NOT_OURS_TEXT;
  if (!/^(fetch failed|failed to fetch|load failed|terminated|network error|networkerror when attempting to fetch resource\.?)$/i.test(m)) return m || 'failed';
  const code = e?.cause?.code;
  return `r0 could not be reached, or the connection broke off (${typeof code === 'string' && /^[A-Z0-9_]{2,40}$/.test(code) ? code : m}). Check the internet connection of this computer and try again`;
}
/** NIGHT-4e: the gateway's free-tier message says "use a code or buy credits"; on the command line this says how. */
export function freeUsedUp(m: string, free: boolean, doc?: string): string {
  return doc && free && /free credits/i.test(m) && /used up/i.test(m)
    ? `${m} To go on now, start it again with a credit code in R0_CODE (r0c-...) or --key-file FILE (a Base Sepolia test wallet key that holds test USDC) instead of --free: https://docs.r0.computer/${doc}`
    : m;
}
const isJson = (t: string): boolean => { try { JSON.parse(t); return true; } catch { return false; } };

/** `r0 serve` spends the owner's credits, and any website can send a form-like request to 127.0.0.1 without asking the
 *  browser first. So without --token-file a request that a web page made, or that came under another host name (DNS rebinding), is refused. */
export function fromWebPage(h: Record<string, string | string[] | undefined>): boolean {
  const local = (name: string) => ['127.0.0.1', 'localhost', '[::1]'].includes(name);
  try { if (h.host !== undefined && !local(new URL('http://' + h.host).hostname)) return true; } catch { return true; }
  if (h.origin === undefined) return h['sec-fetch-site'] === 'cross-site';
  try { return !local(new URL(String(h.origin)).hostname); } catch { return true; }
}

type Json = Record<string, unknown>;
const NOT_LISTED = 'r0 does not list that model now: r0 lists only models whose enclave passed its attestation check. See GET /v1/models (r0.models.list() in the SDK).';
const notListed = (e: unknown) => /^model not offered: /.test(String((e as Error)?.message ?? ''));
/** NIGHT-4w: the not-listed answer with the closest listed ids, when there are any. */
export const notListedText = (e: unknown) => { const near = /; closest: (.+)$/.exec(String((e as Error)?.message ?? ''))?.[1]; return near ? `${NOT_LISTED} Did you mean ${near.split(', ').join(' or ')}?` : NOT_LISTED; };
const err = (status: number, message: string, type = 'invalid_request_error', code?: string) => new Response(JSON.stringify({ error: { message, type, ...(code ? { code } : {}) } }), { status, headers: { 'content-type': 'application/json' } });
/** NIGHT-4n: no credits left is its own case: status 402 with code 'insufficient_credits'. It used to be 502 r0_error,
 *  like a provider that is down, so callers could not tell "buy credits" from "try later", and OpenAI's own clients
 *  retried it twice with backoff (they retry 5xx and 429, not 402). */
export const NO_CREDITS = 'insufficient_credits';
const noCredits = (m: string) => Object.assign(new Error(m), { code: NO_CREDITS });
/** NIGHT-4ae: the free tier used up for today (this address, or everyone) is status 429 with its own code, so a program can
 *  switch to a code or credits instead of reading the sentence; it was 429 r0_error with no code, like any other refusal. */
export const FREE_USED_UP_CODE = 'free_credits_used_up';
/** NIGHT-4am: r0's relay refused the request (too many from this address this minute; already retried once, nothing
 *  sent). It was 502 r0_error, like r0 being down, so a program could not tell it from an outage and OpenAI's clients
 *  retried it at once, into the same limit. Now 429 'rate_limited' with Retry-After, which those clients wait for. */
export const RATE_LIMITED = 'rate_limited';
const relayBusy = (e: any, m: string) => !!e?.notSent && /^Too many requests from this connection/.test(m);
const rateLimited = (m: string) => new Response(JSON.stringify({ error: { message: m, type: 'r0_error', code: RATE_LIMITED } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '60' } });
/** NIGHT-48c: the connection went silent (stallFetch); its own code, so a program can tell it from r0 being down. */
export const STALLED_CODE = 'stalled';
const stalledErr = (e: any, m: string) => e instanceof StalledError || e?.code === STALLED_CODE || /^The connection to r0 sent nothing for \d+ seconds/.test(m);
const freeGone = (e: any, m: string) => e?.status === 429 && /free credits/i.test(m) && /used up/i.test(m);

/** NIGHT-4z: the request fields r0 reads (and the usual ones of OpenAI's clients that it lets through). */
const FIELDS = ['model', 'messages', 'max_tokens', 'max_completion_tokens', 'stream', 'stream_options', 'temperature', 'top_p', 'presence_penalty',
  'frequency_penalty', 'seed', 'stop', 'tools', 'tool_choice', 'parallel_tool_calls', 'response_format', 'reasoning_effort', 'n', 'user', 'logprobs',
  'top_logprobs', 'logit_bias', 'metadata', 'store', 'service_tier', 'modalities', 'prediction', 'audio', 'web_search_options', 'verbosity', 'functions', 'function_call', 'system'];
/** Fields of other servers (vLLM, Ollama, OpenRouter, Mistral) that are near one of FIELDS but are not typos. */
const OTHERS = ['top_k', 'min_p', 'top_a', 'typical_p', 'repetition_penalty', 'best_of', 'echo', 'suffix', 'num_ctx', 'random_seed', 'safe_prompt', 'reasoning', 'thinking', 'include_reasoning', 'extra_body', 'stream_usage', 'tool_config', 'options', 'models', 'provider', 'transforms', 'route'];
/** A field that is not one of FIELDS but one or two letters away from one (or the same with other case, - for _): [field, meant]. */
export function misspelledField(keys: string[]): [string, string] | undefined {
  const dist = (a: string, b: string) => {
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
    return prev[b.length];
  };
  for (const k of keys) {
    if (FIELDS.includes(k) || OTHERS.includes(k)) continue;
    const flat = k.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().replace(/-/g, '_');
    const hit = FIELDS.find((f) => f === flat) ?? FIELDS.filter((f) => f.length >= 4).find((f) => dist(flat, f) <= (f.length >= 8 ? 2 : 1));
    if (hit) return [k, hit];
  }
  return undefined;
}

/** NIGHT-4y: shape mistakes said what was wrong in general only ("messages must be a non-empty array" for a plain
 *  string, "message content must be ..." for { text } or Gemini's parts); now which message, what it had, and the form. */
const FORM = '[{ "role": "user", "content": "Hello" }]';
const ROLE_FOR: Record<string, string> = { human: 'user', model: 'assistant', ai: 'assistant', bot: 'assistant', function: 'tool' };
export function cleanMessages(x: unknown): ChatMessage[] | string {
  if (x === undefined || x === null) return `messages is missing: give a list such as ${FORM}`;
  if (typeof x === 'string') return `messages is a text, not a list: give ${FORM.replace('Hello', x.length > 40 ? x.slice(0, 40) + '...' : x.replace(/["\\]/g, '\\$&'))}`;
  if (!Array.isArray(x)) return `messages is ${typeof x === 'object' ? 'one object' : `a ${typeof x}`}, not a list: put the message${typeof x === 'object' ? '' : 's'} in [ ], such as ${FORM}`;
  if (!x.length) return `messages is empty: give at least one, such as ${FORM}`;
  if (x.length > MAX_MESSAGES) return `at most ${MAX_MESSAGES} messages`;
  const out: ChatMessage[] = [];
  for (const [i, m] of (x as any[]).entries()) {
    if (!m || typeof m !== 'object') return `messages[${i}] is ${m === null ? 'null' : `a ${typeof m}`}: each message is an object such as { "role": "user", "content": "Hello" }`;
    if (!['system', 'user', 'assistant', 'developer', 'tool'].includes(m.role)) {
      const like = typeof m.role === 'string' ? ROLE_FOR[m.role.toLowerCase()] ?? (['system', 'user', 'assistant', 'developer', 'tool'].includes(m.role.toLowerCase()) ? m.role.toLowerCase() : undefined) : undefined;
      return `messages[${i}] has ${m.role === undefined ? 'no role' : `role ${JSON.stringify(m.role).slice(0, 40)}`}: use system, user, assistant or tool${like ? ` (here probably "${like}")` : ''}`;
    }
    if (m.role === 'tool') {
      const t = typeof m.content === 'string' ? m.content : Array.isArray(m.content) && m.content.every((p: any) => p?.type === 'text' && typeof p.text === 'string') ? m.content.map((p: any) => p.text).join('\n') : undefined;
      if (typeof m.tool_call_id !== 'string' || !m.tool_call_id || t === undefined) return 'a tool message needs tool_call_id and its result as text';
      out.push({ role: 'tool', tool_call_id: m.tool_call_id, content: t }); continue;
    }
    if (m.role === 'assistant' && m.tool_calls !== undefined && m.tool_calls !== null && !(Array.isArray(m.tool_calls) && !m.tool_calls.length)) {
      const calls = readToolCalls(m.tool_calls);
      if (!calls || (m.content !== undefined && m.content !== null && typeof m.content !== 'string')) return 'tool_calls must be the calls of an earlier answer, as it returned them';
      out.push({ role: 'assistant', content: m.content ?? '', tool_calls: calls }); continue;
    }
    const role = m.role === 'developer' ? 'system' : m.role;
    if (typeof m.content === 'string') { out.push({ role, content: m.content }); continue; }
    if (!Array.isArray(m.content)) {
      const other = ['text', 'parts', 'message', 'msg', 'prompt', 'body'].find((k) => m[k] !== undefined);
      return `messages[${i}] ${m.content === undefined ? `has no content${other ? ` (it has "${other}", which is not read)` : ''}` : `has content that is a ${m.content === null ? 'null' : typeof m.content}`}: content must be a text, or a list of parts such as [{ "type": "text", "text": "Hello" }]`;
    }
    const parts: any[] = [];
    for (const p of m.content) {
      if (p?.type === 'text' && typeof p.text === 'string') parts.push({ type: 'text', text: p.text });
      else if (p?.type === 'image_url' && typeof p.image_url?.url === 'string' && /^data:image\/(jpeg|png);base64,/.test(p.image_url.url)) parts.push({ type: 'image_url', image_url: { url: p.image_url.url } });
      else return 'only text parts and image_url parts with a JPEG or PNG data URL are accepted (no remote image URLs: they would be fetched outside the enclave)';
    }
    // Text-only arrays become plain strings, so the answer gets a receipt.
    out.push(parts.every((p) => p.type === 'text') ? { role, content: parts.map((p) => p.text).join('\n') } : { role, content: parts });
  }
  return out;
}

export interface ServeOptions extends Options { /** NIGHT-4e: docs page (path#anchor) that the free-tier-used-up error points to, set by the r0 commands (the SDK has its own hint) */ freeHint?: string; /** paid credits; without, the public free tier is used (for trying it out) */ tokens?: TokenSource; /** if set, callers must send Authorization: Bearer <token> */ token?: string; strict?: boolean; log?: (line: string) => void;
  /** OC1: each receipt as it arrives, to keep on this computer (r0 endpoint writes them to ~/.r0/receipts.jsonl) */
  onReceipt?: (receipt: unknown, model: string) => void;
  /** S1-dev: Shielded models ("shielded/..."), only when named, with an invite code; tickets kept in `pool` */
  shielded?: ShieldedSetup;
  /** NIGHT-48c: how long a connection may stay silent before a request ends (default 75 s; for tests) */
  stallMs?: number }

/** S1-dev: the only fields a Shielded request may carry; anything else is refused rather than silently dropped. */
const SHIELDED_FIELDS = new Set(['model', 'messages', 'max_tokens', 'max_completion_tokens', 'stream', 'stream_options', 'tools', 'tool_choice', 'n']);

/** The request handler (fetch-style), so it runs under node:http and in tests. */
export function agentHandler(o: ServeOptions) {
  const log = o.log ?? (() => {});
  const { tokens: pool, token: _bearer, log: _log, strict: _strict, onReceipt: _onReceipt, shielded: sh, stallMs, ...given } = o;
  // NIGHT-48c: every request this client makes ends with a plain sentence when the connection goes silent
  const base = { ...given, fetchImpl: stallFetch(o.fetchImpl ?? ((i: RequestInfo | URL, init?: RequestInit) => fetch(i, init)), stallMs) };
  const shTickets = sh ? programTickets({ ...base, ...sh }) : undefined;
  const keep = (res: { sent: boolean; receipt?: unknown; model: string }) => { if (res.sent && res.receipt) try { o.onReceipt?.(res.receipt, res.model); } catch { /* a full disk must not lose the answer */ } };
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    if (o.token && req.headers.get('authorization') !== `Bearer ${o.token}`) return err(401, 'missing or wrong bearer token', 'authentication_error');
    // SA-apiedges: GET /v1/models/{model} (OpenAI "retrieve model"; r0 ids hold a slash, raw or %2F) reads the same list
    const one = /^\/(?:v1\/)?models\/(.+)$/.exec(url.pathname);
    if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models' || one)) {
      let cfg: any, why = '';
      try { cfg = await config({ api: o.api, fetchImpl: base.fetchImpl }); } catch (e) { why = plainError(e); /* no network, wrong api, not JSON */ }
      if (!Array.isArray(cfg?.models)) return err(502, `r0 could not be reached: the model list did not load${why ? ` (${why})` : ''}`, 'r0_error');
      const now = Math.floor(Date.now() / 1000);
      // S1-dev: Shielded models only when asked for by name (?shielded=1), never mixed into the default list
      const shieldedList = () => (cfg.shielded?.programs ? cfg.shielded.models ?? [] : []).map((m: any) => ({ id: m.id, object: 'model', created: now, owned_by: 'shielded', r0: { shielded: true, note: SHIELDED_LABEL, name: m.name, family: m.family, context: m.context, tools: (cfg.shielded.programs.tools ?? []).includes(m.id) } }));
      const verifiedList = () => cfg.models.filter(sendable).map((m: any) => ({ id: m.id, object: 'model', created: now, owned_by: m.provider, r0: { credits: m.credits, context: m.context, images: !!m.images, note: 'listed only after r0\'s attestation check; checked again on every call' } }));
      if (one) {
        let id: string | undefined;
        try { id = decodeURIComponent(one[1]); } catch { /* bad %-escape */ }
        const hit = id === undefined ? undefined : [...verifiedList(), ...(sh ? shieldedList() : [])].find((m: any) => m.id === id);
        return hit ? Response.json(hit) : new Response(JSON.stringify({ error: { message: NOT_LISTED, type: 'invalid_request_error', code: 'model_not_found' } }), { status: 404, headers: { 'content-type': 'application/json' } });
      }
      if (url.searchParams.get('shielded') === '1') return Response.json({ object: 'list', data: shieldedList() });
      return Response.json({ object: 'list', data: verifiedList() });
    }
    if (req.method !== 'POST' || !(url.pathname === '/v1/chat/completions' || url.pathname === '/chat/completions')) return err(404, 'unknown route: use POST /v1/chat/completions, GET /v1/models or GET /v1/models/{model}', 'not_found');
    const raw = await req.text();
    if (raw.length > MAX_BODY) return err(413, 'request too large');
    let b: Json;
    try { b = JSON.parse(raw); } catch { return err(400, 'body is not JSON'); }
    const messages = cleanMessages(b.messages);
    if (typeof messages === 'string') return err(400, messages);
    // NIGHT-4y: Anthropic's form puts the instructions in a top-level system field; it was dropped without a word, so
    // the model answered without them. OpenAI's API refuses unknown fields too.
    if (b.system !== undefined && b.system !== null) return err(400, 'system is not a field of a chat request here (that is the Anthropic API\'s form), so the instructions would be left out: put them first in messages, as { "role": "system", "content": "..." }');
    // NIGHT-4z: a misspelled field (temprature, max_token) was ignored without a word, so the answer came with the
    // model's own setting. Fields r0 does not know are still let through (clients send their own), unless one is a
    // near miss of a field r0 reads.
    const typo = misspelledField(Object.keys(b));
    if (typo) return err(400, `${typo[0]} is not a field r0 reads, so it would be ignored: did you mean ${typo[1]}?`);
    for (const k of ['max_tokens', 'max_completion_tokens']) if (b[k] !== undefined && b[k] !== null && !(typeof b[k] === 'number' && Number.isInteger(b[k]) && b[k] > 0)) return err(400, `${k} must be a whole number above 0 (it is ${JSON.stringify(b[k]).slice(0, 30)}), or left out`);
    if (b.n !== undefined && b.n !== 1) return err(400, 'n must be 1');
    if (typeof b.model === 'string' && b.model.startsWith(SHIELDED_PREFIX)) return shieldedRoute(b, messages, req.signal);
    const how = sampling(b);
    if (typeof how === 'string') return err(400, how);
    if (b.reasoning_effort !== undefined && b.reasoning_effort !== null && b.reasoning_effort !== 'none' && b.reasoning_effort !== 'low') return err(400, "reasoning_effort must be 'none' or 'low' (leave it out for the model's own)");
    const effort = b.reasoning_effort === 'none' || b.reasoning_effort === 'low' ? b.reasoning_effort as 'none' | 'low' : undefined;
    const maxTokens = typeof b.max_tokens === 'number' ? b.max_tokens : typeof b.max_completion_tokens === 'number' ? b.max_completion_tokens : undefined;
    const stream = b.stream === true;
    const id = 'chatcmpl-r0-' + crypto.randomUUID().replace(/-/g, '').slice(0, 24);
    const created = Math.floor(Date.now() / 1000);
    const t0 = Date.now();

    const run = (onDelta?: (t: string) => void, onReasoning?: (t: string) => void, onToolCalls?: (d: unknown[]) => void) => chat({ ...base, model: typeof b.model === 'string' && b.model ? b.model : undefined, messages, maxTokens, sampling: how, ...(effort ? { effort } : {}), strict: o.strict, onDelta, onReasoning, onToolCalls, signal: req.signal, ...(pool ? { tokens: (n: number) => pool.take(n), onUnanswered: (t: string[], e: unknown) => pool.failed?.(t, e) } : {}) });
    const r0Of = (res: Awaited<ReturnType<typeof chat>>) => ({
      verification: { state: res.verification.state, provider: res.verification.provider, measurement: res.verification.identity?.measurement },
      ...(res.sent && res.receipt ? { receipt: res.receipt } : {}),
      // Some models take a wish for JSON only as advice, so the client says whether it came true.
      ...(res.sent && how.response_format && how.response_format.type !== 'text' && !res.toolCalls.length ? { valid_json: isJson(res.answer) } : {}),
      ...(res.sent && !res.receipt ? { receipt_note: 'no receipt for messages with images' } : {}),
    });
    const ended = (res: { cut: boolean; toolCalls: unknown[] }) => (res.cut ? 'length' : res.toolCalls.length ? 'tool_calls' : 'stop');
    const refused = (res: Awaited<ReturnType<typeof chat>>) => {
      const failed = res.checks.filter((c) => c.status === 'fail').map((c) => c.label);
      return err(503, `not sent: ${(res as any).strict ?? (failed.length ? 'failed checks: ' + failed.join('; ') : 'verification did not pass')}`, 'r0_verification_failed');
    };

    if (!stream) {
      try {
        const res = await run();
        if (!res.sent) { log(`refused model=${res.model}`); return refused(res); }
        keep(res);
        log(`answered model=${res.model} ms=${Date.now() - t0} credits_left=${o.tokens?.left() ?? 'free'}`);
        return Response.json({ id, object: 'chat.completion', created, model: res.model,
          choices: [{ index: 0, message: { role: 'assistant', content: res.toolCalls.length && !res.answer ? null : res.answer, ...(res.toolCalls.length ? { tool_calls: res.toolCalls } : {}), ...(res.reasoning ? { reasoning_content: res.reasoning } : {}) }, finish_reason: ended(res) }],
          usage: res.usage, r0: r0Of(res) }, { headers: { 'x-r0-verification': res.verification.state, ...(res.receipt ? { 'x-r0-receipt-hash': (res.receipt as any).receiptHash ?? '' } : {}) } });
      } catch (e: any) {
        const m = freeUsedUp(plainError(e), !o.tokens, o.freeHint); log(`error ${m}`);
        // NIGHT-4g: a model r0 does not list is the caller's mistake (404 model_not_found, as OpenAI's API answers), not
        // r0 being down: a 502 made OpenAI's own clients retry it twice with backoff before showing the error
        if (notListed(e)) return new Response(JSON.stringify({ error: { message: notListedText(e), type: 'invalid_request_error', code: 'model_not_found' } }), { status: 404, headers: { 'content-type': 'application/json' } });
        if (e?.code === NO_CREDITS) return err(402, m, 'r0_error', NO_CREDITS);
        if (e?.code === CREDITS_FILE_CODE) return err(400, m, 'invalid_request_error', CREDITS_FILE_CODE); // NIGHT-54d: set-up, not an outage (no retries)
        if (relayBusy(e, m)) return rateLimited(m);
        return err(e?.status === 429 ? 429 : 502, m, 'r0_error', freeGone(e, m) ? FREE_USED_UP_CODE : stalledErr(e, m) ? STALLED_CODE : undefined);
      }
    }

    // Streaming: OpenAI chunk format; the last chunk carries the r0 receipt, then [DONE].
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async start(ctl) {
        const send = (x: unknown) => ctl.enqueue(enc.encode(`data: ${JSON.stringify(x)}\n\n`));
        let first = true, model = typeof b.model === 'string' ? b.model : '';
        try {
          const part = (d: object) => { send({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: first ? { role: 'assistant', ...d } : d, finish_reason: null }] }); first = false; };
          const res = await run((t) => part({ content: t }), (t) => part({ reasoning_content: t }), (d) => part({ tool_calls: d }));
          model = res.model;
          if (!res.sent) { const r = refused(res); send(await r.json()); log(`refused model=${res.model}`); }
          else {
            keep(res);
            send({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: {}, finish_reason: ended(res) }], r0: r0Of(res) });
            if ((b.stream_options as any)?.include_usage === true) send({ id, object: 'chat.completion.chunk', created, model, choices: [], usage: res.usage ?? null });
            log(`answered model=${res.model} ms=${Date.now() - t0} stream credits_left=${o.tokens?.left() ?? 'free'}`);
          }
        } catch (e: any) { const m = freeUsedUp(plainError(e), !o.tokens, o.freeHint); send(notListed(e) ? { error: { message: notListedText(e), type: 'invalid_request_error', code: 'model_not_found' } } : { error: { message: m, type: 'r0_error', ...(e?.code === NO_CREDITS ? { code: NO_CREDITS } : e?.code === CREDITS_FILE_CODE ? { code: CREDITS_FILE_CODE } : freeGone(e, m) ? { code: FREE_USED_UP_CODE } : relayBusy(e, m) ? { code: RATE_LIMITED } : stalledErr(e, m) ? { code: STALLED_CODE } : {}) } }); log(`error ${m}`); }
        ctl.enqueue(enc.encode('data: [DONE]\n\n'));
        ctl.close();
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } });
  };

  /** S1-dev: a Shielded request. The provider reads it: personal data is swapped on this computer first (shieldedClient.ts). */
  async function shieldedRoute(b: Json, messages: ChatMessage[], signal: AbortSignal): Promise<Response> {
    if (!sh || !shTickets) return err(400, 'Shielded models need an invite code (the shielded option, or R0_SHIELDED_INVITE). Verified models are the default and need none.');
    const extra = Object.keys(b).filter((k) => !SHIELDED_FIELDS.has(k) && b[k] !== undefined && b[k] !== null);
    if (extra.length) return err(400, `Shielded models take only model, messages, max_tokens, tools and tool_choice here (not ${extra.join(', ')})`);
    let tools: unknown[] | undefined, toolChoice: string | undefined;
    if (b.tools !== undefined && b.tools !== null && !(Array.isArray(b.tools) && !b.tools.length)) {
      const t = readTools(b.tools); if (typeof t === 'string') return err(400, t);
      tools = t.map((x: any) => ({ type: 'function', function: { name: x.function.name, ...(x.function.description !== undefined ? { description: x.function.description } : {}), ...(x.function.parameters !== undefined ? { parameters: x.function.parameters } : {}) } }));
      if (b.tool_choice !== undefined && b.tool_choice !== null) { if (!['auto', 'none', 'required'].includes(b.tool_choice as string)) return err(400, 'tool_choice must be auto, none or required for Shielded models'); toolChoice = b.tool_choice as string; }
    } else if (b.tool_choice !== undefined && b.tool_choice !== null && b.tool_choice !== 'auto' && b.tool_choice !== 'none') return err(400, 'tool_choice needs tools');
    const model = b.model as string, stream = b.stream === true, id = 'chatcmpl-r0-' + crypto.randomUUID().replace(/-/g, '').slice(0, 24), created = Math.floor(Date.now() / 1000), t0 = Date.now();
    const maxTokens = typeof b.max_tokens === 'number' ? b.max_tokens : typeof b.max_completion_tokens === 'number' ? b.max_completion_tokens : undefined;
    const r0 = (swapped: object) => ({ verification: { state: 'shielded', provider: 'shielded' }, shielded: { note: SHIELDED_LABEL, swapped } });
    const go = (onDelta?: (t: string) => void, onReasoning?: (t: string) => void, onToolCalls?: (d: unknown[]) => void) => shieldedCompletion({ ...base, ...sh!, tickets: shTickets! }, { model, messages: messages as any, maxTokens, tools, toolChoice, onDelta, onReasoning, onToolCalls, signal });
    const fail = (e: any) => { const m = plainError(e); log(`shielded error ${m}`); return err([400, 403, 404, 413, 429].includes(e?.status) ? e.status : e?.status === 503 ? 503 : 502, m, [400, 404, 413].includes(e?.status) ? 'invalid_request_error' : 'r0_error', stalledErr(e, m) ? STALLED_CODE : undefined); };
    if (!stream) {
      try {
        const res = await go();
        log(`answered shielded model=${model} ms=${Date.now() - t0}`);
        return Response.json({ id, object: 'chat.completion', created, model, choices: [{ index: 0, message: { role: 'assistant', content: res.toolCalls.length && !res.answer ? null : res.answer, ...(res.toolCalls.length ? { tool_calls: res.toolCalls } : {}), ...(res.reasoning ? { reasoning_content: res.reasoning } : {}) }, finish_reason: res.finish }], r0: r0(res.swapped) }, { headers: { 'x-r0-shielded': '1' } });
      } catch (e) { return fail(e); }
    }
    const enc = new TextEncoder();
    return new Response(new ReadableStream<Uint8Array>({
      async start(ctl) {
        const send = (x: unknown) => ctl.enqueue(enc.encode(`data: ${JSON.stringify(x)}\n\n`));
        let first = true;
        const part = (d: object) => { send({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: first ? { role: 'assistant', ...d } : d, finish_reason: null }] }); first = false; };
        try {
          const res = await go((t) => part({ content: t }), (t) => part({ reasoning_content: t }), (d) => part({ tool_calls: d }));
          send({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: {}, finish_reason: res.finish }], r0: r0(res.swapped) });
          if ((b.stream_options as any)?.include_usage === true) send({ id, object: 'chat.completion.chunk', created, model, choices: [], usage: null });
          log(`answered shielded model=${model} ms=${Date.now() - t0} stream`);
        } catch (e: any) { const m = plainError(e); send({ error: { message: m, type: 'r0_error', ...(stalledErr(e, m) ? { code: STALLED_CODE } : {}) } }); log(`shielded error ${m}`); }
        ctl.enqueue(enc.encode('data: [DONE]\n\n'));
        ctl.close();
      },
    }), { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-r0-shielded': '1' } });
  }
}

/** Serves the handler on 127.0.0.1 only (an agent on the same machine calls it). Returns the server. */
export async function serve(o: ServeOptions & { port: number; host?: string }) {
  const host = o.host ?? '127.0.0.1';
  if (!['127.0.0.1', '::1', 'localhost'].includes(host)) throw new Error('r0 serve listens on this machine only (127.0.0.1): anyone who reaches it could spend your credits');
  const http = await import('node:http');
  const handle = agentHandler(o);
  // NIGHT-51d: requests in progress, so that a stop (docker stop, systemctl restart, Ctrl+C) can end them in words
  const open = new Set<{ cut: (why: string) => void; done: Promise<void> }>();
  const server = http.createServer(async (req, res) => { let end!: () => void; const me = { cut: (_: string) => {}, done: new Promise<void>((ok) => (end = ok)) }; open.add(me); try {
    if (!o.token && fromWebPage(req.headers)) { req.resume(); res.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'this endpoint is for programs on this machine, not for web pages (a website could spend your credits)', type: 'authentication_error' } })); return; }
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const chunks: Buffer[] = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_BODY) { res.writeHead(413).end(); return; } chunks.push(c as Buffer); }
    const headers = new Headers(); for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    let cutWhy: string | undefined; const cutP = new Promise<null>((ok) => { me.cut = (why) => { cutWhy = why; ok(null); }; });
    const stopped = () => { ac.abort(); if (!res.headersSent) res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: cutWhy, type: 'r0_error', code: STOPPING_CODE } })); };
    const r = await Promise.race([handle(new Request(`http://${host}${req.url}`, { method: req.method, headers, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks), signal: ac.signal })), cutP]);
    if (!r) { stopped(); return; }
    res.writeHead(r.status, Object.fromEntries(r.headers));
    if (r.body) {
      const rd = r.body.getReader(), sse = /event-stream/.test(r.headers.get('content-type') ?? '');
      for (;;) {
        const x = await Promise.race([rd.read(), cutP]);
        if (!x) { if (sse) res.write(`data: ${JSON.stringify({ error: { message: cutWhy, type: 'r0_error', code: STOPPING_CODE } })}\n\ndata: [DONE]\n\n`); rd.cancel().catch(() => {}); ac.abort(); break; }
        if (x.done) break; res.write(x.value);
      }
    }
    res.end();
  } catch { /* a malformed address, or the caller went away: never the end of the server */ if (!res.headersSent) res.statusCode = 400; res.end(); } finally { open.delete(me); end(); } });
  // NIGHT-4v: a port already taken (a second r0 serve, another dev server) was an unhandled 'error' event: Node's
  // stack trace and exit. Now a plain sentence with what to do.
  await new Promise<void>((ok, no) => {
    server.once('error', (e: any) => no(new Error(e?.code === 'EADDRINUSE' ? `port ${o.port} on this machine is already in use (another r0 serve, or another program). Stop that one, or pick a free port: --port ${o.port + 1}` : e?.code === 'EACCES' ? `port ${o.port} needs administrator rights on this machine; pick a port above 1024, such as --port 8790` : `could not listen on ${host}:${o.port} (${e?.code ?? e?.message ?? e})`)));
    server.listen(o.port, host, () => { server.removeAllListeners('error'); ok(); });
  });
  /** NIGHT-51d: stop taking requests, give the ones in progress up to `ms` to finish, then end each one still open
   *  with a sentence (an error event before [DONE] in a stream, a 503 otherwise) instead of a cut connection.
   *  Returns how many were still open and were ended so. */
  const drain = async (ms: number, why = STOPPING_TEXT): Promise<number> => {
    server.close(); server.closeIdleConnections?.();
    const left = [...open];
    if (left.length) await Promise.race([Promise.all(left.map((x) => x.done)), new Promise((ok) => setTimeout(ok, ms).unref())]);
    const cut = [...open]; for (const x of cut) x.cut(why);
    await Promise.race([Promise.all(cut.map((x) => x.done)), new Promise((ok) => setTimeout(ok, 1000).unref())]);
    server.closeAllConnections?.();
    return cut.length;
  };
  return Object.assign(server, { drain, inProgress: () => open.size });
}
export const STOPPING_CODE = 'server_stopping';
export const STOPPING_TEXT = 'r0 serve was stopped on this computer before this answer ended. Start it again and send the request again';
