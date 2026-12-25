// MAIN2 (PREPARED, SWITCHED OFF): x402 credit purchases paid with real USDC on Base mainnet.
//
// Nothing here runs unless every condition of main2Gate() holds, and one of them is the owner's own line "MAIN2 GO" in
// ~/work/TASK.md. Until then the gateway sells test credits on Base Sepolia only (x402.ts).
//
// Design:
// - one switch (R0_MAIN2=1) plus the owner's line plus a payee address the owner gives (a cold wallet: no key for it
//   is ever on this server; the gate refuses r0's own hot addresses), plus CDP API keys for Coinbase's facilitator;
// - a separate blind issuer (own key, own origin, own spent list): a test credit is never a mainnet credit and the
//   reverse, because a token only verifies under the key and origin it was made for;
// - launch limits checked BEFORE settlement and booked after (owner, MAIN-all 2026-12-23, for the first two weeks): at
//   most 10 USD per purchase and per paying wallet per UTC day, 100 USD per UTC day in total; a reservation is taken
//   atomically, so parallel purchases cannot pass a limit together;
// - on mainnet a facilitator's "settled" is not taken on its word: the transaction is read from the chain (status,
//   USDC moved from the payer to the payee, at least the price) before any credit is signed;
// - an automatic stop (a file next to the ledger) on any accounting mismatch, a broken ledger, or by hand
//   (tools/main2-off.sh); while the file exists every mainnet purchase is refused before anything is signed or settled;
// - hourly reconciliation: USDC received by the payee onchain must equal what the ledger booked as paid.
import fs from 'node:fs';
import path from 'node:path';
import { createPrivateKey, randomBytes, sign as edSign, type KeyObject } from 'node:crypto';
import { getAddress, isAddress, parseAbiItem, parseEventLogs, type Address } from 'viem';

export const BASE_MAINNET = 'eip155:8453';
export const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const CDP_FACILITATOR = 'https://api.cdp.coinbase.com/platform/v2/x402';
/** Origin of mainnet credits: tokens made for app.r0.computer (test credits) do not verify here, and the reverse. */
export const MAIN2_ORIGIN = ['credits-base.r0.computer'];
/** Launch limits (MAIN-all): the owner reviews them two weeks after MAIN2 GO. */
export const LIMITS = { purchaseUsdMax: 10, walletUsdPerDay: 10, totalUsdPerDay: 100 } as const;
export interface Limits { purchaseUsdMax?: number; walletUsdPerDay: number; totalUsdPerDay: number }
/** SEC-self: test-network sales (Base Sepolia). Test USDC costs nothing (a faucet gives 10 per captcha, 10,000 credits),
 *  while the credits spend real provider balance, so these limits are what holds that spend. Env overrides:
 *  R0_TEST_SALES_WALLET_USD, R0_TEST_SALES_DAY_USD (each 0.1 to 1000). */
export const TEST_LIMITS = { purchaseUsdMax: 1, walletUsdPerDay: 3, totalUsdPerDay: 10 } as const;
export function testSalesLimits(env: Record<string, string | undefined>): Limits {
  const n = (k: string, d: number) => { const v = Number(env[k]); return env[k] !== undefined && Number.isFinite(v) && v >= 0.1 && v <= 1000 ? v : d; };
  return { purchaseUsdMax: TEST_LIMITS.purchaseUsdMax, walletUsdPerDay: n('R0_TEST_SALES_WALLET_USD', TEST_LIMITS.walletUsdPerDay), totalUsdPerDay: n('R0_TEST_SALES_DAY_USD', TEST_LIMITS.totalUsdPerDay) };
}
export const GO_LINE = 'MAIN2 GO';

export interface CdpKey { id: string; secret: string }
export type Gate = { on: false; why: string } | { on: true; payTo: `0x${string}`; cdp: CdpKey };

/** Every condition, in the order an owner would fix them. `hot`: r0's own addresses whose keys are on this server. */
export function main2Gate(o: { env: Record<string, string | undefined>; taskFile: string; offFile: string; cdpFile: string; hot: string[] }): Gate {
  if (o.env.R0_MAIN2 !== '1') return { on: false, why: 'R0_MAIN2 is not 1' };
  let task = '';
  try { task = fs.readFileSync(o.taskFile, 'utf8'); } catch { return { on: false, why: 'TASK.md not readable' }; }
  if (!task.split('\n').some((l) => l.trim() === GO_LINE)) return { on: false, why: `the owner has not written "${GO_LINE}" in TASK.md` };
  if (fs.existsSync(o.offFile)) return { on: false, why: `stopped: ${firstLine(o.offFile)}` };
  const to = o.env.R0_MAIN2_PAYTO ?? '';
  if (!isAddress(to, { strict: false }) || /^0x0{40}$/i.test(to)) return { on: false, why: 'R0_MAIN2_PAYTO is not an address' };
  if (o.hot.some((h) => h.toLowerCase() === to.toLowerCase())) return { on: false, why: 'R0_MAIN2_PAYTO is a key on this server; it must be a cold wallet' };
  const cdp = readCdp(o.cdpFile);
  if (!cdp) return { on: false, why: 'CDP API key missing (see OWNER_TODO.md)' };
  return { on: true, payTo: getAddress(to), cdp };
}
const firstLine = (f: string) => { try { return fs.readFileSync(f, 'utf8').split('\n')[0].slice(0, 200); } catch { return 'off'; } };

/** .secrets/cdp.env: CDP_API_KEY_ID=... and CDP_API_KEY_SECRET=... (never printed). */
export function readCdp(file: string): CdpKey | undefined {
  let t = '';
  try { t = fs.readFileSync(file, 'utf8'); } catch { return undefined; }
  const v = (k: string) => new RegExp(`^${k}=(.*)$`, 'm').exec(t)?.[1]?.trim().replace(/^"(.*)"$/s, '$1').replace(/\\n/g, '\n');
  const id = v('CDP_API_KEY_ID'), secret = v('CDP_API_KEY_SECRET');
  return id && secret ? { id, secret } : undefined;
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');
/** The private key of a CDP API key: a PEM EC key (ES256) or a base64 Ed25519 key (64 bytes: seed then public key). */
function cdpPrivate(secret: string): { key: KeyObject; alg: 'ES256' | 'EdDSA' } {
  if (secret.includes('BEGIN')) return { key: createPrivateKey(secret), alg: 'ES256' };
  const raw = Buffer.from(secret, 'base64');
  if (raw.length !== 64) throw new Error('CDP key secret: expected a PEM key or 64 base64 bytes');
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), raw.subarray(0, 32)]); // PKCS#8 Ed25519
  return { key: createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }), alg: 'EdDSA' };
}

/** A short-lived bearer JWT for one CDP REST call (method, host and path are inside the token). */
export function cdpJwt(k: CdpKey, method: string, url: string, now = Math.floor(Date.now() / 1000)): string {
  const { key, alg } = cdpPrivate(k.secret);
  const u = new URL(url);
  const head = { alg, kid: k.id, typ: 'JWT', nonce: randomBytes(16).toString('hex') };
  const body = { sub: k.id, iss: 'cdp', aud: ['cdp_service'], nbf: now, exp: now + 120, uris: [`${method} ${u.host}${u.pathname}`] };
  const data = `${b64u(JSON.stringify(head))}.${b64u(JSON.stringify(body))}`;
  const sig = alg === 'EdDSA' ? edSign(null, Buffer.from(data), key) : edSign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' });
  return `${data}.${b64u(sig)}`;
}

/** For HTTPFacilitatorClient({ url: CDP_FACILITATOR, createAuthHeaders }). */
export function cdpAuthHeaders(k: CdpKey, base = CDP_FACILITATOR) {
  return async () => {
    const h = (method: string, p: string) => ({ Authorization: `Bearer ${cdpJwt(k, method, `${base}/${p}`)}` });
    return { verify: h('POST', 'verify'), settle: h('POST', 'settle'), supported: h('GET', 'supported') };
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Limits and ledger

export interface Booked { at: string; from: string; usd: number; tx: string; credits: number }
interface Day { day: string; wallets: Record<string, number>; total: number }
export interface Reservation { id: string; from: string; usd: number }
/** X402-mainnet: a payment handed to the facilitator (payer and EIP-3009 nonce), written before it could settle. */
export interface Intent { at: string; from: string; nonce: string; usd: number; /** review (4): clearly refused, nothing delivered */ refused?: boolean }

/** Per-day limits with reservations, and an append-only ledger of paid purchases (one JSON line each). */
export class Main2Guard {
  private d: Day;
  private held = new Map<string, Reservation>();
  /** SEC-self: transactions already in the ledger. A purchase is booked once, whatever path finds it paid (the device
   *  asking again after a restart, the hold sweep, a crash between the ledger and settled.txt): a second line for the
   *  same transaction would read as a mismatch and stop sales. */
  private bookedTx = new Set<string>();
  /** X402-mainnet: payer:nonce of every payment r0 tried to settle (see intend) */
  private intended = new Set<string>();
  readonly intentFile: string;
  constructor(private ledgerFile: string, private offFile: string, private now = () => Date.now(), private limits: Limits = LIMITS, private what = 'Mainnet purchases', private item = 'credits') {
    this.d = { day: this.today(), wallets: {}, total: 0 };
    this.intentFile = ledgerFile.replace(/(\.jsonl)?$/, '-intents.jsonl');
    for (const i of this.intents()) this.intended.add(`${i.from}:${i.nonce}`);
    for (const b of this.ledger()) { if (b.tx) this.bookedTx.add(b.tx.toLowerCase()); if (b.at.slice(0, 10) === this.d.day) this.add(b.from, b.usd); }
  }
  private today() { return new Date(this.now()).toISOString().slice(0, 10); }
  private roll() { const t = this.today(); if (t !== this.d.day) this.d = { day: t, wallets: {}, total: 0 }; }
  private add(from: string, usd: number) { const f = from.toLowerCase(); this.d.wallets[f] = round((this.d.wallets[f] ?? 0) + usd); this.d.total = round(this.d.total + usd); }
  private heldBy(from?: string) { let n = 0; for (const r of this.held.values()) if (!from || r.from === from) n += r.usd; return n; }

  stopped(): string | undefined { return fs.existsSync(this.offFile) ? firstLine(this.offFile) : undefined; }
  stop(reason: string) {
    try { fs.mkdirSync(path.dirname(this.offFile), { recursive: true }); fs.writeFileSync(this.offFile, `${reason.replace(/\n/g, ' ').slice(0, 300)}\n${new Date(this.now()).toISOString()}\n`, { mode: 0o600, flag: 'wx' }); } catch { /* already stopped */ }
  }
  /** Taken before settlement; refused (with the reason a buyer may see) when a limit or the stop says no. Synchronous,
   *  so two purchases at the same moment cannot both pass a limit. */
  reserve(from: string, usd: number): Reservation | string {
    if (this.stopped()) return `${this.what} are paused. Nothing was charged.`;
    this.roll();
    const f = from.toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(f) || !(usd > 0)) return 'bad purchase';
    if (this.limits.purchaseUsdMax !== undefined && usd > this.limits.purchaseUsdMax + 1e-9) return `One purchase can be at most ${this.limits.purchaseUsdMax} USD for now. Nothing was charged.`;
    if ((this.d.wallets[f] ?? 0) + this.heldBy(f) + usd > this.limits.walletUsdPerDay + 1e-9) return `This wallet can buy at most ${this.limits.walletUsdPerDay} USD of ${this.item} per UTC day for now. Nothing was charged.`;
    if (this.d.total + this.heldBy() + usd > this.limits.totalUsdPerDay + 1e-9) return `Today's limit for ${this.item === 'credits' ? 'credit' : this.item} sales is reached. Try again after 00:00 UTC. Nothing was charged.`;
    const r = { id: randomBytes(12).toString('hex'), from: f, usd };
    this.held.set(r.id, r);
    return r;
  }
  release(r: Reservation) { this.held.delete(r.id); }
  /** X402-mainnet: written BEFORE a payment is handed to the facilitator. The hourly reconciliation matches an unbooked
   *  transfer to the payee by its authorization's nonce: one r0 tried to settle is a lost sale whatever its price (refund
   *  list, sales stop); any other is a gift or dust. False when it cannot be written: then nothing may be settled. */
  intend(from: string, nonce: string, usd: number): boolean {
    const f = from.toLowerCase(), n = nonce.toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(f) || !/^0x[0-9a-f]{64}$/.test(n)) return false;
    if (this.intended.has(`${f}:${n}`)) return true;
    try { fs.mkdirSync(path.dirname(this.intentFile), { recursive: true }); fs.appendFileSync(this.intentFile, JSON.stringify({ at: new Date(this.now()).toISOString(), from: f, nonce: n, usd }) + '\n', { mode: 0o600 }); }
    catch { return false; }
    this.intended.add(`${f}:${n}`);
    return true;
  }
  /** Review (4): the facilitator clearly refused this payment and r0 delivered nothing. A transfer with this nonce that
   *  appears later (the payer broadcast the authorization themselves) goes to the refund list without stopping sales. */
  refused(from: string, nonce: string) {
    const f = from.toLowerCase(), n = nonce.toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(f) || !/^0x[0-9a-f]{64}$/.test(n)) return;
    try { fs.appendFileSync(this.intentFile, JSON.stringify({ at: new Date(this.now()).toISOString(), from: f, nonce: n, usd: 0, refused: true }) + '\n', { mode: 0o600 }); } catch { /* then it counts as a lost sale: the safe side */ }
  }
  intents(): Intent[] {
    let t = '';
    try { t = fs.readFileSync(this.intentFile, 'utf8'); } catch { return []; }
    const out: Intent[] = [];
    for (const l of t.split('\n')) { if (!l) continue; try { const i = JSON.parse(l); if (typeof i.from === 'string' && typeof i.nonce === 'string') out.push(i); } catch { /* a torn last line */ } }
    return out;
  }
  /** Books a settled purchase. A ledger that cannot be written stops sales (the payment itself already went through). */
  commit(r: Reservation, tx: string, credits: number) {
    if (!this.held.delete(r.id)) return;
    if (tx && this.bookedTx.has(tx.toLowerCase())) return; // already booked (see bookedTx)
    if (tx) this.bookedTx.add(tx.toLowerCase());
    this.roll(); this.add(r.from, r.usd);
    const b: Booked = { at: new Date(this.now()).toISOString(), from: r.from, usd: r.usd, tx, credits };
    try { fs.mkdirSync(path.dirname(this.ledgerFile), { recursive: true }); fs.appendFileSync(this.ledgerFile, JSON.stringify(b) + '\n', { mode: 0o600 }); }
    catch { this.stop('ledger could not be written'); }
  }
  /** A purchase found paid onchain after its reservation was gone (the device asked again after a lost answer): booked
   *  without a limit check, because the money already moved. */
  paidLate(from: string, usd: number, tx: string, credits: number) {
    const r = { id: randomBytes(12).toString('hex'), from: from.toLowerCase(), usd };
    this.held.set(r.id, r); this.commit(r, tx, credits);
  }
  ledger(): Booked[] {
    let t = '';
    try { t = fs.readFileSync(this.ledgerFile, 'utf8'); } catch { return []; }
    const out: Booked[] = [];
    for (const l of t.split('\n')) {
      if (!l) continue;
      try { const b = JSON.parse(l); if (typeof b.tx === 'string' && typeof b.usd === 'number' && typeof b.from === 'string' && typeof b.at === 'string') { out.push(b); continue; } } catch { /* below */ }
      this.stop('ledger has a broken line'); break;
    }
    return out;
  }
  today_(): { day: string; total: number } { this.roll(); return { day: this.d.day, total: this.d.total }; }
}
const round = (x: number) => Math.round(x * 1e6) / 1e6;

// ---------------------------------------------------------------------------------------------------------------
// Reconciliation

/** A USDC transfer to the payee, read from the chain. */
export interface Received { tx: string; from: string; usd: number; /** X402-mainnet: the EIP-3009 nonce the transfer used (read for unbooked transfers only) */ nonce?: string }
export interface Recon { ok: boolean; booked: number; received: number; missing: string[]; unbooked: string[]; mismatched: string[]; /** SEC-self: unbooked transfers smaller than the cheapest pack */ small: string[]; /** SEC-self (review B3): booked transactions that brought MORE than booked (refund list, no stop) */ overpaid: string[];
  /** X402-mainnet review (4): transfers of a payment r0 had clearly refused and not delivered (refund list, no stop) */ refunds: string[] }
/** SEC-self: the cheapest pack. An unbooked transfer below it cannot be a lost purchase (a purchase pays exactly a pack
 *  price), so it is listed but does not stop sales: otherwise anyone could stop them with a zero or dust transfer. */
export const MIN_PACK_USD = 0.1;

/** Paid and booked must match transaction by transaction. `missing`: booked but not onchain (credits given without
 *  payment: stop). `unbooked`: received but not booked (paid, not delivered: goes to the refund list, and stops sales
 *  while unexplained; any transfer to the payee counts, as r0 cannot tell a lost purchase from a gift). `mismatched`:
 *  amounts differ. */
export function reconcile(booked: Booked[], received: Received[], minUsd = MIN_PACK_USD, intents: Intent[] = []): Recon {
  const on = new Map<string, number>();
  for (const r of received) on.set(r.tx.toLowerCase(), round((on.get(r.tx.toLowerCase()) ?? 0) + r.usd));
  const bk = new Map<string, number>();
  for (const b of booked) bk.set(b.tx.toLowerCase(), round((bk.get(b.tx.toLowerCase()) ?? 0) + b.usd));
  const missing = [...bk.keys()].filter((t) => !on.has(t));
  const notBooked = [...on.keys()].filter((t) => !bk.has(t));
  // X402-mainnet: a transfer whose authorization r0 itself tried to settle is a lost sale at any price (the paid jobs
  // cost 0.01 and 0.05); only a small transfer r0 never asked for is dust that cannot stop sales.
  const key = (f: string, n: string) => `${f.toLowerCase()}:${n.toLowerCase()}`;
  const mine = new Set(intents.filter((i) => !i.refused).map((i) => key(i.from, i.nonce)));
  const no = new Set(intents.filter((i) => i.refused).map((i) => key(i.from, i.nonce)));
  const ours = new Set(received.filter((r) => r.nonce && mine.has(key(r.from, r.nonce)) && !no.has(key(r.from, r.nonce))).map((r) => r.tx.toLowerCase()));
  const refunds = notBooked.filter((t) => received.some((r) => r.tx.toLowerCase() === t && r.nonce && no.has(key(r.from, r.nonce))));
  const rest = notBooked.filter((t) => !refunds.includes(t));
  const small = rest.filter((t) => !ours.has(t) && on.get(t)! < minUsd - 1e-9), unbooked = rest.filter((t) => !small.includes(t));
  // SEC-self (review B3): only less than booked is a loss for r0 and stops sales; more (a buyer adding a transfer to the
  // payee in their own settlement transaction) goes to the refund list
  const mismatched = [...bk.keys()].filter((t) => on.has(t) && on.get(t)! < bk.get(t)! - 1e-6);
  const overpaid = [...bk.keys()].filter((t) => on.has(t) && on.get(t)! > bk.get(t)! + 1e-6);
  const sum = (m: Map<string, number>) => round([...m.values()].reduce((a, b) => a + b, 0));
  return { ok: !missing.length && !unbooked.length && !mismatched.length, booked: sum(bk), received: sum(on), missing, unbooked, mismatched, small, overpaid, refunds };
}

/** One reconciliation run: stops sales on any mismatch and writes the refund list (paid, not delivered). */
export function runReconcile(g: Main2Guard, received: Received[], refundFile: string, since?: string, alert?: (line: string) => void): Recon {
  const booked = g.ledger().filter((b) => !since || b.at >= since);
  const r = reconcile(booked, received, MIN_PACK_USD, g.intents());
  if (r.unbooked.length || r.overpaid.length || r.refunds.length) {
    const over = new Map(booked.map((b) => [b.tx.toLowerCase(), b.usd]));
    const lines = [...received.filter((x) => r.unbooked.includes(x.tx.toLowerCase())).map((x) => `${x.tx} ${x.from} ${x.usd}`),
      ...received.filter((x) => r.refunds.includes(x.tx.toLowerCase())).map((x) => `${x.tx} ${x.from} ${x.usd} refused-then-paid`),
      ...r.overpaid.map((t) => `${t} overpaid ${Math.round((received.filter((x) => x.tx.toLowerCase() === t).reduce((a, x) => a + x.usd, 0) - (over.get(t) ?? 0)) * 1e6) / 1e6}`)];
    let cur = ''; try { cur = fs.readFileSync(refundFile, 'utf8'); } catch { /* new */ }
    const add = lines.filter((l) => !cur.includes(l.split(' ')[0]));
    if (add.length) fs.appendFileSync(refundFile, add.join('\n') + '\n', { mode: 0o600 });
  }
  if (!r.ok) {
    const was = g.stopped();
    g.stop(`reconciliation: ${r.missing.length} booked not onchain, ${r.unbooked.length} received not booked, ${r.mismatched.length} amounts differ`);
    // MAIN-all: tell the owner once, when this mismatch stops sales (not every hour after)
    if (!was) try { alert?.(`- ALERT ${new Date().toISOString().slice(0, 16)} UTC: mainnet credit sales STOPPED by reconciliation: booked ${r.booked} USD, received ${r.received} USD; ${r.missing.length} booked not onchain, ${r.unbooked.length} received not booked (refund list), ${r.mismatched.length} amounts differ. Reopen only after checking: tools/main2-off.sh --reopen\n`); } catch { /* the stop holds anyway */ }
  }
  return r;
}

// ---------------------------------------------------------------------------------------------------------------
// Reading what the payee received, and the wiring the server uses when the gate is open

const TRANSFER_EV = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');

/** USDC transfers to the payee between two blocks, in windows the node accepts. */
export async function receivedBetween(client: any, payTo: string, fromBlock: bigint, toBlock: bigint, window = 10_000n): Promise<Received[]> {
  const out: Received[] = [];
  for (let a = fromBlock; a <= toBlock; a += window) {
    const end = a + window - 1n < toBlock ? a + window - 1n : toBlock;
    const logs: any[] = await client.getLogs({ address: USDC_BASE as Address, event: TRANSFER_EV, args: { to: payTo as Address }, fromBlock: a, toBlock: end });
    for (const l of logs) out.push({ tx: l.transactionHash, from: String(l.args.from).toLowerCase(), usd: Number(l.args.value) / 1e6 });
  }
  return out;
}

const USED_EV = parseAbiItem('event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)');
/** X402-mainnet: the nonce of each transfer not in the ledger, from its transaction's AuthorizationUsed event (by the
 *  same payer). A receipt that cannot be read throws: the run is tried again next hour rather than guessing. */
export async function addNonces(client: any, received: Received[], booked: Booked[], o: { prices?: number[]; cache?: Map<string, string> } = {}): Promise<Received[]> {
  const bk = new Set(booked.map((b) => b.tx.toLowerCase()));
  // review (5): only a transfer of exactly a sale price can be a lost sale; dust is never looked up, and a nonce once
  // read is remembered, so the receipts read per run stay few
  const prices = o.prices ?? SALE_PRICES_USD, cache = o.cache ?? new Map<string, string>();
  const out: Received[] = [];
  for (const r of received) {
    const t = r.tx.toLowerCase();
    if (bk.has(t) || !prices.some((p) => Math.abs(p - r.usd) < 1e-9)) { out.push(r); continue; }
    if (!cache.has(t)) {
      const rc = await client.getTransactionReceipt({ hash: r.tx as `0x${string}` });
      const used = parseEventLogs({ abi: [USED_EV], logs: rc.logs }).find((u: any) => u.address.toLowerCase() === USDC_BASE.toLowerCase() && String(u.args.authorizer).toLowerCase() === r.from.toLowerCase());
      cache.set(t, used ? String((used as any).args.nonce).toLowerCase() : '');
    }
    const n = cache.get(t);
    out.push(n ? { ...r, nonce: n } : r);
  }
  return out;
}
/** Every price r0 sells at on mainnet (credit packs and paid jobs), in USD; kept equal to x402.ts PACKS and
 *  x402Prices.ts PRICES by a test. */
export const SALE_PRICES_USD = [0.01, 0.05, 0.1, 0.5, 1];

/** Hourly: everything since the first booking day's start must match. The start block is kept in a small state file. */
export function startReconcile(g: Main2Guard, o: { client: any; payTo: string; stateFile: string; refundFile: string; everyMs?: number; log?: (m: string) => void; /** MAIN-all: one line to the owner when a mismatch stops sales */ alert?: (line: string) => void }) {
  const cache = new Map<string, string>();
  let failed = 0;
  const run = async () => {
    try {
      let st: { from: string; at: string } | undefined;
      try { st = JSON.parse(fs.readFileSync(o.stateFile, 'utf8')); } catch { /* first run */ }
      const head: bigint = await o.client.getBlockNumber();
      if (!st) { st = { from: String(head), at: new Date().toISOString() }; fs.writeFileSync(o.stateFile, JSON.stringify(st), { mode: 0o600 }); }
      const got = await receivedBetween(o.client, o.payTo, BigInt(st.from), head);
      const r = runReconcile(g, await addNonces(o.client, got, g.ledger().filter((b) => b.at >= st!.at), { cache }), o.refundFile, st.at, o.alert);
      failed = 0;
      o.log?.(`main2 reconcile: ${r.ok ? 'ok' : 'MISMATCH, sales stopped'} (booked ${r.booked} USD, received ${r.received} USD)`);
    } catch (e: any) {
      // review (5): not failing open for long: the owner hears of it after 3 runs in a row, sales stop after 6
      failed++;
      o.log?.(`main2 reconcile: chain not readable (${String(e?.message ?? e).slice(0, 80)}); tried again next hour (${failed} in a row)`);
      if (failed === 3) try { o.alert?.(`- ALERT ${new Date().toISOString().slice(0, 16)} UTC: mainnet reconciliation could not read Base 3 hours in a row; sales stop after 6.\n`); } catch { /* logged */ }
      if (failed >= 6 && !g.stopped()) { g.stop(`reconciliation could not read Base ${failed} hours in a row`); try { o.alert?.(`- ALERT ${new Date().toISOString().slice(0, 16)} UTC: mainnet sales STOPPED: reconciliation could not read Base 6 hours in a row. Reopen after checking: tools/main2-off.sh --reopen\n`); } catch { /* the stop holds */ } }
    }
  };
  setTimeout(run, 60_000).unref();
  return setInterval(run, o.everyMs ?? 3600_000).unref();
}
