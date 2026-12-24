// MAIN-test (2): the mainnet trial of the trade card's code with the MT wallet (owner GO 2026-12-24, BACKLOG MAIN-test).
// Each trade runs exactly the app's steps: quote (lib/swap.ts), Chainlink check (lib/priceCheck.ts), plan, simulation,
// the second check through a separate node (lib/secondSource.ts, here mainnet.base.org standing in for the wallet's
// node), then blockers() with a 10 USDC per-trade limit. Only when nothing blocks are the transactions sent.
//
//   faults  read-only on Base: a stale feed, a missing feed, a bad quote and an amount over the limit must be refused
//           before signing. Sends nothing.
//   fork    the same trades on a local anvil fork of Base, impersonating the MT address (no key used, nothing public):
//             anvil --fork-url https://base-rpc.publicnode.com --port 18547 --chain-id 8453 --silent &
//             npx tsx tools/main-trial.ts fork http://127.0.0.1:18547
//   live    the real trades on Base mainnet, signed with MAIN_TEST_KEY (.secrets/main-test.env; never printed).
//           Guards: chain 8453, the key's address must be the MT address, at most 10 transactions in total over all
//           runs (counted in .data/main-trial.json before each send), never more than the wallet holds.
//
// Trades: sell about 5 USD of ETH for USDC, then buy ETH with 2 USDC (exact approval + swap).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPublicClient, createWalletClient, http, parseAbi, formatUnits, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base } from 'viem/chains';
import { parseIntent, getQuote, buildPlan, simulatePlan, blockers, cardSummary, NETS, type Reader, type Call, type Quote } from '../packages/app/src/lib/swap.ts';
import { feedPrices, comparePrices, gapText, FEEDS } from '../packages/app/src/lib/priceCheck.ts';
import { secondCheck } from '../packages/app/src/lib/secondSource.ts';
import { trimSimulation } from '../packages/gateway/src/chainRead.ts';

const MT = '0x50838BCE3e2D75B1226330B7107105bE9A6aEdb2' as const;
const RELAY_RPC = 'https://base-rpc.publicnode.com'; // the node r0's relay uses for Base (chainRead.ts)
const WALLET_RPC = 'https://mainnet.base.org'; // a different operator: stands in for the user's wallet node
const CAP_USDC = 10, SLIP = 50, MAX_TXS = 10;
const LEDGER = path.join(os.homedir(), 'work/chat/.data/main-trial.json');
const B = NETS.base, ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)']);

const mode = process.argv[2];
if (!['faults', 'fork', 'live'].includes(mode)) { console.error('usage: main-trial.ts faults | fork <anvil url> | live'); process.exit(2); }
const relayUrl = mode === 'fork' ? process.argv[3] ?? 'http://127.0.0.1:18547' : RELAY_RPC;

function rpcReader(url: string): Reader {
  return async (_c, calls) => {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(calls.map((c, id) => ({ jsonrpc: '2.0', id, ...c }))), signal: AbortSignal.timeout(20_000) });
    const j: any[] = await r.json();
    return calls.map((c, i) => {
      const x = j.find((y) => y.id === i);
      if (x?.error) return { error: String(x.error.message ?? x.error) };
      // as r0's relay does (chainRead.ts): the simulation's one block is handed back as its calls
      if (c.method === 'eth_simulateV1') { const blk = Array.isArray(x?.result) ? x.result[0] : undefined; return blk ? { result: trimSimulation(blk.calls) } : { error: 'no simulation result' }; }
      return { result: x?.result };
    });
  };
}
const relay = rpcReader(relayUrl);
// On the fork the second party must see the fork's state (balances, the swap call); its feeds are the fork's copy of
// Base, which a different node would also give within the 1% agreement.
const wallet = mode === 'fork' ? rpcReader(relayUrl) : rpcReader(WALLET_RPC);
const pub = createPublicClient({ chain: base, transport: http(relayUrl) });
const big = (o: unknown) => JSON.stringify(o, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));

async function checks(text: string, o: { relay?: Reader; cap?: number } = {}) {
  const rd = o.relay ?? relay;
  const intent = (parseIntent(text, 'base') as any).intent;
  if (!intent) throw new Error(`not an order: ${text}`);
  const q = await getQuote(rd, intent, MT);
  const t0 = Date.now();
  const relayUsd = await feedPrices(rd, [q.intent.pay, q.intent.receive]);
  const pc = comparePrices(q, relayUsd, { pay: B.tokens[q.intent.pay].decimals, receive: B.tokens[q.intent.receive].decimals });
  const plan = buildPlan(q, MT, SLIP);
  const sim = await simulatePlan(rd, q, plan, MT).catch((e) => ({ ok: false as const, why: String(e?.message ?? e).slice(0, 80) }));
  const second = await secondCheck(wallet, { q, plan, owner: MT, slippageBps: SLIP, relayUsd });
  const stop = blockers(q, { capUsdc: o.cap ?? CAP_USDC, capOk: false, slippageBps: SLIP, walletChainId: 8453, ageMs: Date.now() - t0, delegateOk: false,
    sim: sim.ok ? { ok: true } : { ok: false, why: sim.why }, price: { ok: pc.ok, text: gapText(pc, false) }, usd: second.usd, needSecond: true, second });
  return { q, plan, sim, pc, second, stop, relayUsd, card: cardSummary(q, plan, relayUsd.ETH) };
}

/** A reader that changes the relay's answers for one fault. */
function faulty(kind: 'stale' | 'missing' | 'badquote'): Reader {
  return async (c, calls) => {
    const r = await relay(c, calls);
    return r.map((x, i) => {
      const to = String((calls[i].params as any)?.[0]?.to ?? '').toLowerCase();
      const feed = Object.values(FEEDS).some((f) => f.feed.toLowerCase() === to) && to === FEEDS.ETH.feed.toLowerCase();
      if (kind === 'missing' && feed) return { error: 'execution reverted' };
      if (kind === 'stale' && feed && typeof x.result === 'string') { const h = x.result.slice(2); return { result: '0x' + h.slice(0, 192) + (BigInt(Math.floor(Date.now() / 1000) - 7200)).toString(16).padStart(64, '0') + h.slice(256) }; }
      if (kind === 'badquote' && to === B.quoter.toLowerCase() && typeof x.result === 'string' && x.result.length >= 66) { const v = BigInt(x.result.slice(0, 66)) / 2n; return { result: '0x' + v.toString(16).padStart(64, '0') + x.result.slice(66) }; }
      return x;
    });
  };
}

async function faults() {
  const out: Record<string, string[]> = {};
  for (const k of ['stale', 'missing', 'badquote'] as const) out[k] = (await checks('swap 0.001 ETH to USDC', { relay: faulty(k) })).stop;
  out.overLimit = (await checks('swap 0.005 ETH to USDC', { cap: 5 })).stop;
  const clean = (await checks('swap 0.001 ETH to USDC')).stop;
  console.log(big({ faults: out, clean }));
  for (const [k, v] of Object.entries(out)) if (!v.length) throw new Error(`fault ${k} was not refused`);
  if (!out.overLimit.some((x) => /per-trade limit/.test(x))) throw new Error('over the limit not refused');
  if (clean.length) throw new Error('the clean order was refused: ' + clean.join(' '));
  console.log('faults: all refused before signing; the clean order passes');
}

function ledger(): { txs: { hash: string; what: string; at: string }[] } { try { return JSON.parse(fs.readFileSync(LEDGER, 'utf8')); } catch { return { txs: [] }; } }

async function trade(text: string, send: (t: { to: Hex; data: Hex; value: bigint; what: string }) => Promise<Hex>) {
  const c = await checks(text);
  const tin = B.tokens[c.q.intent.pay], tout = B.tokens[c.q.intent.receive];
  if (c.stop.length) { console.log(big({ text, refused: c.stop })); throw new Error(`refused before signing: ${c.stop.join(' ')}`); }
  const bal = async (t: typeof tin) => (t.native ? pub.getBalance({ address: MT }) : pub.readContract({ address: t.address, abi: ERC20, functionName: 'balanceOf', args: [MT] }));
  const [in0, out0, eth0] = [await bal(tin), await bal(tout), await pub.getBalance({ address: MT })];
  const paid = c.plan.maxIn;
  if (in0 < paid) throw new Error(`the wallet holds ${formatUnits(in0, tin.decimals)} ${tin.symbol}, less than ${formatUnits(paid, tin.decimals)}`);
  const sent: { hash: Hex; what: string; gasUsed: string; gasPrice: string; feeEth: string }[] = [];
  for (const t of c.plan.txs) {
    const hash = await send({ to: t.to as Hex, data: t.data, value: t.value, what: t.what });
    const rc = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
    sent.push({ hash, what: t.what, gasUsed: rc.gasUsed.toString(), gasPrice: rc.effectiveGasPrice.toString(), feeEth: formatUnits(rc.gasUsed * rc.effectiveGasPrice + ((rc as any).l1Fee ? BigInt((rc as any).l1Fee) : 0n), 18) });
    if (rc.status !== 'success') { console.log(big({ text, sent })); throw new Error(`${t.what}: reverted`); }
  }
  const [in1, out1] = [await bal(tin), await bal(tout)];
  const allowance = tin.native ? 0n : await pub.readContract({ address: tin.address, abi: ERC20, functionName: 'allowance', args: [MT, B.router] });
  // ETH bought: the balance change plus the network fees paid from it
  const feesWei = sent.reduce((x, y) => x + BigInt(Math.round(Number(y.feeEth) * 1e18)), 0n);
  const received = out1 - out0 + (tout.native ? feesWei : 0n);
  const r = { text, card: c.card, quoted: formatUnits(c.q.amountOut, tout.decimals), minOut: formatUnits(c.plan.minOut, tout.decimals), paidIn: formatUnits(in0 - in1, tin.decimals),
    receivedOut: tout.native ? `${formatUnits(received, 18)} (ETH balance change plus the network fees)` : formatUnits(received, tout.decimals), ethChange: formatUnits((await pub.getBalance({ address: MT })) - eth0, 18),
    feeds: c.relayUsd, secondSim: c.second.sim, allowanceAfter: allowance.toString(), sent };
  console.log(big(r));
  if (received < c.plan.minOut) throw new Error('received less than the minimum on the card');
  if (!tin.native && allowance !== 0n) throw new Error('approval not used up exactly');
  return r;
}

if (mode === 'faults') await faults();
else {
  let send: (t: { to: Hex; data: Hex; value: bigint; what: string }) => Promise<Hex>;
  if (mode === 'fork') {
    const j = (method: string, params: unknown[]) => fetch(relayUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then((r) => r.json());
    if (parseInt((await j('eth_chainId', [])).result, 16) !== 8453) throw new Error('the fork is not of Base');
    await j('anvil_impersonateAccount', [MT]);
    const w = createWalletClient({ chain: base, transport: http(relayUrl), account: MT });
    send = (t) => w.sendTransaction({ to: t.to, data: t.data, value: t.value, account: MT, chain: base });
  } else {
    const env = Object.fromEntries(fs.readFileSync(path.join(os.homedir(), 'work/.secrets/main-test.env'), 'utf8').split('\n').map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/)).filter(Boolean).map((m) => [m![1], m![2]]));
    const k = env.MAIN_TEST_KEY as string;
    const acct = privateKeyToAccount((k.startsWith('0x') ? k : '0x' + k) as Hex);
    if (acct.address.toLowerCase() !== MT.toLowerCase()) throw new Error('MAIN_TEST_KEY is not the MT address');
    if ((await pub.getChainId()) !== 8453) throw new Error('not Base mainnet');
    const w = createWalletClient({ chain: base, transport: http(RELAY_RPC), account: acct });
    send = async (t) => {
      const l = ledger();
      if (l.txs.length >= MAX_TXS) throw new Error(`the trial's ${MAX_TXS} transactions are used up`);
      const hash = await w.sendTransaction({ to: t.to, data: t.data, value: t.value, account: acct, chain: base });
      l.txs.push({ hash, what: t.what, at: new Date().toISOString() });
      fs.mkdirSync(path.dirname(LEDGER), { recursive: true }); fs.writeFileSync(LEDGER, JSON.stringify(l, null, 1), { mode: 0o600 });
      return hash;
    };
  }
  const which = process.argv[mode === 'fork' ? 4 : 3] ?? 'both';
  const [usd] = [(await feedPrices(relay, ['ETH'])).ETH];
  if (!usd) throw new Error('no ETH price');
  const sellEth = (5 / usd).toFixed(6); // about 5 USD of ETH
  if (which === 'both' || which === 'sell') await trade(`swap ${sellEth} ETH to USDC`, send);
  if (which === 'both' || which === 'buy') await trade('buy 2 USDC of ETH', send);
  console.log('trial ok');
}
