// W7: swap from chat, Base Sepolia (test network) only. The chip reads a swap from what the user typed; the sheet shows
// a quote and a confirmation card; the user signs each transaction in their own browser wallet. r0 and the model never
// sign, never send, never choose the amount, and give no buy or sell advice.
import { stepSay } from '../lib/stepSay.ts';
import { CODE_FIELD } from '../lib/typing.ts';
import { latinDigits } from '../lib/digits.ts';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Config } from '../lib/api.ts';
import type { Intent, Quote, Plan } from '../lib/swap.ts';
import { CreateWalletLines } from './WalletLines.tsx';
import { Icon } from './icons.tsx';
import { Select } from './Select.tsx';
import { WALLET_APPS, WALLET_APP_NOTE, showWalletApps } from '../lib/walletApps.ts';

const CAP_KEY = 'swap-cap';
const SLIPS = [10, 50, 100, 300];
const FAUCET_USDC = 'https://faucet.circle.com/';
const FAUCET_ETH = 'https://docs.base.org/base-chain/tools/network-faucets';
const EXPLORER = { 'base-sepolia': 'https://sepolia.basescan.org/tx/', base: 'https://basescan.org/tx/' } as const;

export { mayBeOrder } from '../lib/orderCheck.ts';
import { mayBeOrder } from '../lib/orderCheck.ts';
import { afterTxError, ensureChain, isDeclined, stillSame, stillWaiting, TX_WAIT_NOTE, walletAccount, walletChainId, walletCode, WalletError, netName, txHashOf, NO_HASH, txRefusal } from '../lib/walletAsk.ts';
import { useBrowserEth } from '../lib/browserWallet.ts';
import { approvalLanded, REPLACED_NOTE, slowNote, unseenText, watchCalls, watchTx, type TxRead } from '../lib/txWatch.ts';
import { ASKED_OK, askedSince, askedText, bumpAsked, clearAsked, noteAsked, type Asked } from '../lib/openTrade.ts';

/** W-trade-chat: the order in the user's own typed words, read on the device (lib/tradeOrder.ts). Shared by the chip
 *  and by Send, which opens the filled card at once instead of sending an order to the model. */
export async function readOrder(draft: string, mainnet: boolean): Promise<import('../lib/tradeOrder.ts').Order | undefined> {
  if (!mayBeOrder(draft)) return undefined;
  const [o, m] = await Promise.all([import('../lib/tradeOrder.ts'), import('../lib/stockMatch.ts')]);
  return o.parseOrder(draft, mainnet ? 'base' : 'base-sepolia', o.stockFinder(m.keptStockList()));
}

/** Under the message box: appears when the draft reads as an order ("buy 100 usd of eth", "sell half my usdc"). Asks
 *  only for what is missing; nothing is fetched until the user taps "Get a quote" or sends. */
export function SwapChip({ draft, onOpen, mainnet, untyped }: { draft: string; onOpen: (i: Intent, note?: string) => void; /** W-trade: only when the gateway offers it (TRADE GO) */ mainnet?: boolean; /** the draft holds pasted or transcribed text */ untyped?: boolean }) {
  // The order with the text it was read from: a chip for an older text is never shown, so a quick tap cannot open the
  // previous order after the user changed the words.
  const [got, setGot] = useState<{ text: string; r?: import('../lib/tradeOrder.ts').Order }>();
  const r = got?.text === draft ? got.r : undefined;
  const setR = (x: import('../lib/tradeOrder.ts').Order | undefined) => setGot({ text: draft, r: x });
  const [fill, setFill] = useState<{ amount?: string; pay?: string; receive?: string }>({});
  const [O, setO] = useState<typeof import('../lib/tradeOrder.ts')>();
  useEffect(() => {
    let live = true;
    setFill({});
    // NIGHT-1ah: the order code (with the wallet and swap libraries under it) loads only for a draft that may be an
    // order; it loaded 150 ms after every chat opened, and on a slow phone it queued ahead of the first check and credits.
    const t = setTimeout(() => { readOrder(draft, !!mainnet).then((x) => { if (live) setGot({ text: draft, r: x }); }); if (mayBeOrder(draft)) import('../lib/tradeOrder.ts').then((m) => live && setO(() => m)); }, 150);
    return () => { live = false; clearTimeout(t); };
  }, [draft, mainnet]);
  if (!r) return null;
  const base = mainnet;
  // An order must be typed: a pasted answer, page or file, or a voice transcript, cannot word a trade.
  if (untyped && r.kind !== 'stock') return <div class="chip notice swap-chip" role="status"><span><Icon name="wallet" size={14} />This swap text was pasted or transcribed. {base ? 'On Base, t' : 'T'}ype the swap yourself, so an answer, a page or a file cannot word a trade for you.</span></div>;
  if (r.kind === 'stock' || r.kind === 'refuse') return <div class="chip notice swap-chip" role="status"><span><Icon name="wallet" size={14} />{r.text}</span></div>;
  if (r.kind === 'order') {
    const i = r.intent;
    return (
      <div class="chip notice swap-chip" role="status">
        <span><Icon name="wallet" size={14} />{i.out !== undefined ? <>This reads as buying exactly {i.amount.replace(/^the cost of /, '')}, paid in {i.pay}</> : <>This reads as a swap of {i.amount} {i.part ? '' : i.pay + ' '}for {i.receive}</>}{i.net === 'base' ? ' on Base. Real funds' : '. Test network only'}; you sign in your own wallet.{r.note ? ` ${r.note}` : ''} Send or tap to see the quote.</span>
        <button class="link" onClick={() => onOpen(i, r.note)}>Get a quote</button>
      </div>
    );
  }
  const go = (x: import('../lib/tradeOrder.ts').Order) => { if (x.kind === 'order') onOpen(x.intent, x.note); else setR(x); };
  if (r.kind === 'pick') return (
    <div class="chip notice swap-chip swap-ask" role="group" aria-label="Which token?">
      <span><Icon name="wallet" size={14} />{r.question} r0 does not guess.</span>
      <span class="row">{r.options.map((o) => <button class="link" onClick={() => O && go(O.finish({ ...r.draft, [r.slot]: o.symbol }))}>Use {o.symbol}</button>)}</span>
    </div>
  );
  const need = (m: 'amount' | 'pay' | 'receive') => r.missing.includes(m);
  const ready = (!need('amount') || !!fill.amount?.trim()) && (!need('pay') || !!fill.pay) && (!need('receive') || !!fill.receive);
  return (
    <form class="chip notice swap-chip swap-ask" aria-label="Complete the order" onSubmit={(e) => { e.preventDefault(); if (O && ready) go(O.finish({ ...r.draft, ...(fill.amount ? { amount: fill.amount.trim() } : {}), ...(fill.pay ? { pay: fill.pay } : {}), ...(fill.receive ? { receive: fill.receive } : {}) })); }}>
      <span><Icon name="wallet" size={14} />{r.question}</span>
      <span class="row">
        {need('amount') && <input aria-label="Amount you pay" {...CODE_FIELD} inputMode="decimal" placeholder="amount" size={8} value={fill.amount ?? ''} onInput={(e) => setFill({ ...fill, amount: (e.target as HTMLInputElement).value })} />}
        {(['pay', 'receive'] as const).filter(need).map((slot) => O && <Select id={`sw-${slot}`} label={slot === 'pay' ? 'Token you pay' : 'Token you receive'} value={fill[slot] ?? ''} onChange={(v) => setFill({ ...fill, [slot]: String(v) })}
          options={[{ value: '', label: slot === 'pay' ? 'pay with' : 'receive' }, ...O.choices({ ...r.draft, ...fill }, slot).map((x) => ({ value: x, label: x }))]} />)}
        <button class="link" type="submit" disabled={!ready}>Get a quote</button>
      </span>
    </form>
  );
}

/** The wallet says it runs several calls as one, all or nothing, on this chain (EIP-5792 capabilities). */
async function atomicOk(eth: any, owner: string, chainId: number): Promise<boolean> {
  try {
    const caps = await eth.request({ method: 'wallet_getCapabilities', params: [owner, ['0x' + chainId.toString(16)]] });
    const c = caps?.['0x' + chainId.toString(16)] ?? caps?.[String(chainId)];
    return c?.atomic?.status === 'supported' || c?.atomic?.status === 'ready' || c?.atomicBatch?.supported === true;
  } catch { return false; }
}
type Step = { what: string; state: 'wait' | 'sign' | 'mining' | 'done' | 'failed'; hash?: string; note?: string; trade?: boolean };

export function SwapSheet({ cfg, intent, note, onExplain, onAccount }: { cfg: Config; intent: Intent; /** W-trade-chat: e.g. 'Dollars are paid in USDC.' */ note?: string; onExplain: (r: { name: string; text: string; summary: string }) => void; /** W-wallet-create: "I already have a wallet" opens Account */ onAccount?: () => void }) {
  const [S, setS] = useState<typeof import('../lib/swap.ts')>();
  const [owner, setOwner] = useState<string>();
  const [walletKind, setWalletKind] = useState<string>();
  const [q, setQ] = useState<Quote>();
  const [qAt, setQAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [slip, setSlip] = useState(50);
  const [cap, setCap] = useState<number>();
  // W-trade-easy (5): an order above the limit (Settings, Trades) asks once on this card
  // SEC-swapsrc (S3): the order's value when the user allowed it; a new quote of a higher value asks again
  const [allowed, setAllowed] = useState<number>();
  // W-trade-easy (3): ETH's price (Chainlink on Base) for the fee in dollars; (2) whether the wallet runs approve + swap as one
  const [usd, setUsd] = useState<number>();
  const [atomic, setAtomic] = useState<boolean>();
  const [chainId, setChainId] = useState<number>();
  const [steps, setSteps] = useState<Step[]>();
  // NIGHT-2f: a trade asked of this wallet by a page that was closed before the wallet answered, and sent since
  const [asked, setAsked] = useState<Asked>();
  const [flags, setFlags] = useState<import('../lib/txExplain.ts').Flag[]>([]);
  const [signing, setSigning] = useState(false);
  const [created, setCreated] = useState<string>();
  // W-wallet-create: loaded before any tap, so the wallet window can open inside the tap itself (Safari's rule)
  const [baseLib, setBaseLib] = useState<typeof import('../lib/baseAccount.ts')>();
  const [walletLib, setWalletLib] = useState<typeof import('../lib/wallet.ts')>();
  // W-trade (mainnet): the simulation of the current plan, the user's confirmation of their own delegation, and the
  // builder code (on by default, said on the card, can be turned off).
  const [sim, setSim] = useState<{ ok: boolean; why?: string; key: string }>();
  // W-trade-easy (7): the pool's price against Chainlink's feeds on Base, for the quote with this `key`
  const [pc, setPc] = useState<{ ok: boolean; text?: string; usd?: Record<string, number>; key: string }>();
  const [delegateOk, setDelegateOk] = useState(false);
  // SEC-swapsrc (S6): off unless the user ticks it: the code tags the user's own public transaction
  const [builder, setBuilder] = useState(false);
  // The refs change at once, the state only with the next render: a double click must not start two swaps, and a
  // closed card must not open another wallet prompt.
  const running = useRef(false), open = useRef(true);
  // W-trade-chat: "half my usdc" becomes an exact amount once, from the balance read when the first quote is made.
  const cur = useRef<Intent | undefined>(intent.part ? undefined : intent), auto = useRef(0);
  const eth = useBrowserEth();
  const NET = intent.net ?? 'base-sepolia';
  const N = S?.NETS[NET] ?? { chainId: NET === 'base' ? 8453 : 84532, name: NET === 'base' ? 'Base' : 'Base Sepolia (test network)', test: NET !== 'base', tokens: {} as Record<string, { decimals: number }> };

  const reader = async () => { const { relayReader } = await import('../lib/walletInsight.ts'); return relayReader(cfg) as unknown as import('../lib/swap.ts').Reader; };

  async function quote(o = owner) {
    setErr(''); setBusy(true);
    try {
      const s = S ?? (await import('../lib/swap.ts'));
      if (!cur.current) cur.current = await s.resolvePart(await reader(), intent, o);
      const x = await s.getQuote(await reader(), cur.current, o);
      setQ(x); setQAt(Date.now()); setNow(Date.now()); setSim(undefined); setPc(undefined);
      checkPrice(x).then((c) => setPc({ ...c, key: x.at })).catch(() => setPc({ ok: false, key: x.at }));
      // The device's own checks of what will be signed (W2), shown on the card.
      if (o) {
        const tx = await import('../lib/txExplain.ts');
        const plan = s.buildPlan(x, o, slip, undefined, builder);
        setFlags(plan.txs.flatMap((t) => tx.sortedFlags(tx.parseInput(JSON.stringify({ to: t.to, data: t.data, value: '0x' + t.value.toString(16), chainId: N.chainId }), NET))).filter((f) => f.level !== 'info'));
        if (!N.test) { const r = await s.simulatePlan(await reader(), x, plan, o).catch((e) => ({ ok: false as const, why: String(e?.message ?? e).slice(0, 80) })); setSim({ ...(r.ok ? { ok: true } : { ok: false, why: r.why }), key: x.at }); }
      }
    } catch (e: any) { setErr(e.message || 'The quote failed.'); } finally { setBusy(false); }
  }

  useEffect(() => {
    (async () => {
      const s = await import('../lib/swap.ts'); setS(s);
      const v = await import('../lib/vault.ts');
      const c = await v.get<number>(CAP_KEY).catch(() => undefined);
      if (typeof c === 'number' && c > 0) setCap(c);
      cachedEthUsd(cfg).then(setUsd).catch(() => {});
      const wl = await import('../lib/wallet.ts'); setWalletLib(wl); setBaseLib(await import('../lib/baseAccount.ts'));
      const w = await wl.getWallet().catch(() => undefined);
      setWalletKind(w?.kind === 'browser' && w.via === 'base' ? 'base' : w?.kind); setOwner(w?.address);
      if (w?.kind === 'browser' && eth) { try { setChainId(parseInt(await eth.request({ method: 'eth_chainId' }), 16)); } catch { /* unknown */ } }
      if (w?.kind === 'browser' && w.address) { const rd = await reader(); askedSince((c) => rd(NET, c), w.address, NET === 'base' ? 8453 : 84532).then(setAsked).catch(() => {}); }
      if (w?.kind === 'browser' && w.via === 'base') setAtomic(true);
      else if (w?.kind === 'browser' && eth) atomicOk(eth, w.address, NET === 'base' ? 8453 : 84532).then(setAtomic).catch(() => setAtomic(false));
      await quote(w?.address);
    })();
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => { open.current = false; clearInterval(t); };
  }, []);
  useEffect(() => { if (q && owner) quote(); }, [slip, builder]);
  // Quotes expire (30 s on Base, a minute on the test network) and refresh by themselves while the card is open and
  // nothing is being signed; after 10 refreshes the card waits for "New quote", so an open tab does not keep asking.
  useEffect(() => {
    if (!q || busy || signing || steps?.length || now - qAt < (N.test ? 60_000 : 30_000) || auto.current >= 10) return;
    auto.current++; quote();
  }, [now]);

  async function sign() {
    if (running.current) return;
    running.current = true; setSigning(true);
    try { await signSteps(); } finally { running.current = false; setSigning(false); if (owner && open.current) void clearAsked(owner, N.chainId); }
  }

  async function signSteps() {
    if (!S || !q || !owner) return;
    setErr('');
    if (walletKind === 'base') return signBase(); // no await before it: the wallet window must open inside the tap
    if (!eth) { setErr('No browser wallet found in this browser.'); return; }
    let sentSteps = 0, n = 0, tradeAt = -1;
    // what was sent when a flow stops at step i (0-based): said with every stop, so nobody has to guess
    const sentText = (i: number, again = true) => i === 0 ? 'Nothing was sent.'
      : tradeAt >= 0 && i > tradeAt ? `The trade was sent; step ${i + 1} of ${n} (setting the approval back to 0) was not. You can set it to 0 later from your wallet's approvals list.`
      : `Step ${i + 1} of ${n} and after were not sent; the steps marked done above were.${again ? ' Tap Buy to try again with a fresh quote.' : ''}`;
    try {
      const acct = await walletAccount(eth); // FIX-wallet4100: one permission prompt more on 4100, plain errors
      if (String(acct).toLowerCase() !== owner.toLowerCase()) throw new WalletError(`This browser's wallet is on ${acct.slice(0, 6)}…${acct.slice(-4)}, not ${owner.slice(0, 6)}…${owner.slice(-4)}, the wallet connected in Account. Nothing was sent. Switch accounts in the wallet, then tap Buy again.`);
      // NIGHT-2: switch (or add, then switch) with plain sentences for a refusal, an unknown network or no answer
      const cid = await ensureChain(eth, N.chainId).finally(() => walletChainId(eth).then(setChainId, () => {}));
      // A fresh quote right before signing, so the minimum amount out matches the pool now.
      const fresh = await S.getQuote(await reader(), cur.current ?? intent, owner);
      const plan = S.buildPlan(fresh, owner, slip, undefined, builder);
      // The user agreed to the card they saw: if the pool now gives less than that card's minimum, stop and show the new
      // card instead of signing a lower minimum than the one on screen.
      const shown = S.buildPlan(q, owner, slip, undefined, builder);
      const moved = S.movedText(fresh, plan, q, shown);
      if (moved) {
        setQ(fresh); setQAt(Date.now()); setSim(undefined); recheckPrice(fresh);
        if (!N.test) S.simulatePlan(await reader(), fresh, plan, owner).then((r) => setSim({ ...(r.ok ? { ok: true } : { ok: false, why: r.why }), key: fresh.at })).catch(() => {});
        throw new Error(`The price moved since this card was shown: ${moved}. Nothing was sent. Check the new card, then sign again if you agree.`);
      }
      // Mainnet: the fresh plan is simulated again; it must work before the wallet is asked.
      const fsim = N.test ? undefined : await S.simulatePlan(await reader(), fresh, plan, owner).catch((e) => ({ ok: false as const, why: String(e?.message ?? e).slice(0, 80) }));
      const fpc = N.test ? undefined : await checkPrice(fresh).catch(() => ({ ok: false }));
      // SEC-swapsrc: on Base, a second party (the wallet's own node) checks the prices and the swap before signing
      const SS = N.test ? undefined : await import('../lib/secondSource.ts');
      const second = SS && await SS.secondCheck(SS.walletReader(eth), { q: fresh, plan, owner, slippageBps: slip, relayUsd: fpc && 'usd' in fpc ? (fpc.usd as Record<string, number> | undefined) : undefined });
      const usdNow = second?.usd;
      const plain = !(await atomicOk(eth, owner, N.chainId)); // SWAP-phone: only a plain wallet is stopped for the fee
      const stop = S.blockers(fresh, { capUsdc: cap, capOk: S.allowCovers(allowed, fresh, slip, usdNow), slippageBps: slip, walletChainId: cid, ageMs: 0, delegateOk, sim: fsim && (fsim.ok ? { ok: true } : { ok: false, why: fsim.why }), price: fpc, usd: usdNow, needSecond: !N.test, second, feeCheck: plain });
      if (stop.length) { setQ(fresh); setQAt(Date.now()); keepChecks(fresh, fsim, fpc); throw new Error(stop.join(' ')); }
      setQ(fresh); setQAt(Date.now()); keepChecks(fresh, fsim, fpc);
      n = plan.txs.length; tradeAt = plan.txs.findIndex((t) => t.to.toLowerCase() === S.NETS[NET].router.toLowerCase());
      const st: Step[] = plan.txs.map((t) => ({ what: t.what, state: 'wait', trade: t.to.toLowerCase() === S.NETS[NET].router.toLowerCase() }));
      setSteps([...st]);
      // W-trade-chat: approval and swap in one wallet prompt when the wallet can run them together (EIP-5792, all or
      // nothing); otherwise one prompt per transaction, as before.
      if (plan.txs.length > 1 && await atomicOk(eth, owner, N.chainId)) {
        for (const x of st) { x.state = 'sign'; x.note = 'Confirm both in one wallet prompt.'; }
        setSteps([...st]);
        await stillSame(eth, owner, N.chainId, 'Nothing was sent.');
        const rd = await reader(), read: TxRead = (c) => rd(NET, c);
        await noteAsked(read, { account: owner, chainId: N.chainId, what: askedWhat(fresh) });
        // NIGHT-2af: the bought token's balance before, so a batch the wallet cannot report on is judged by what arrived
        const rcv = N.tokens[fresh.intent.receive] as import('../lib/swap.ts').Tok | undefined;
        const before = rcv ? await tokenBalance(rcv, owner).catch(() => undefined) : undefined;
        const quiet = stillWaiting(() => { for (const x of st) x.note = TX_WAIT_NOTE; setSteps([...st]); });
        const id = await eth.request({ method: 'wallet_sendCalls', params: [{ version: '2.0.0', chainId: '0x' + N.chainId.toString(16), from: owner, atomicRequired: true, calls: plan.txs.map((t) => ({ to: t.to, data: t.data, value: '0x' + t.value.toString(16) })) }] }).finally(quiet)
          .catch((e: unknown) => { throw txRefusal(e, { chainId: N.chainId }) ?? e; }); // NIGHT-2ac
        // NIGHT-2aa: no call id back (closed sheet): nothing to follow, say so instead of asking about "undefined"
        const callsId = typeof id === 'string' ? id : typeof id?.id === 'string' ? id.id : '';
        if (!callsId.trim()) {
          for (const x of st) { x.state = 'failed'; x.note = 'No answer id from the wallet.'; }
          setSteps([...st]);
          throw new WalletError(NO_HASH.replace('a transaction hash', 'an id for the transactions'));
        }
        for (const x of st) { x.state = 'mining'; x.note = 'Waiting for the network.'; }
        setSteps([...st]);
        // NIGHT-2af: followed as long as the one-by-one path, judged by EIP-5792's status codes
        const res = await watchCalls((a) => eth.request(a), callsId, { waitMs: 15 * 60_000, slowMs: 180_000, open: () => open.current,
          onSlow: () => { for (const x of st) x.note = slowNote(3); setSteps([...st]); },
          landed: rcv && before !== undefined ? () => arrived(rcv, before, 1) : undefined });
        res.hashes.forEach((h, i) => { if (st[i]) st[i].hash = h; });
        if (res.state === 'done') {
          for (const x of st) { x.state = 'done'; x.note = 'Sent together.'; }
          setSteps([...st]); await bumpAsked(read, owner, N.chainId); return;
        }
        if (res.state === 'unseen' && !open.current) return; // the card was closed: the vault note covers it on return
        const why = res.state === 'not-sent' ? 'Not sent: the wallet did not put them onchain.'
          : res.state === 'reverted' ? 'Reverted onchain: nothing was swapped.'
          : res.state === 'partial' ? 'Only part of it ran onchain.' : 'Not confirmed.';
        for (const x of st) { x.state = 'failed'; x.note = why; }
        setSteps([...st]);
        if (res.state === 'not-sent') throw new WalletError('Your wallet did not send the approval and the trade: nothing was swapped and no fee was paid. Tap Buy for a fresh quote if you still want it.');
        if (res.state === 'reverted') throw new WalletError('The approval and the trade reverted onchain together: nothing was swapped (the network fee was paid). Tap Buy for a fresh quote if you still want it.');
        if (res.state === 'partial') throw new WalletError('Your wallet reports that only part of it ran onchain. Check your wallet\'s activity list and the token balances before you tap Buy again.');
        throw new WalletError(res.told
          ? 'Not confirmed after 15 minutes. It may still land: check your wallet\'s activity list before you tap Buy again.'
          : 'Your wallet has not reported these transactions after 15 minutes. They may still land: check your wallet\'s activity list before you tap Buy again.');
      }
      for (let i = 0; i < plan.txs.length; i++) {
        if (!open.current) return; // the card was closed: nothing more is asked of the wallet
        const t = plan.txs[i];
        // NIGHT-2: a wallet that changed account or network since the last step stops here, before it is asked
        sentSteps = i;
        await stillSame(eth, owner, N.chainId, sentText(i, false));
        st[i] = { ...st[i], state: 'sign', note: plan.txs.length > 1 ? `Step ${i + 1} of ${plan.txs.length}: confirm it in your wallet.` : 'Confirm it in your wallet.' }; setSteps([...st]);
        // read before the wallet is asked: on Base a trade can land before the next read
        const rd = await reader(), read: TxRead = (c) => rd(NET, c);
        if (i === 0) await noteAsked(read, { account: owner, chainId: N.chainId, what: askedWhat(fresh) });
        const rcv = st[i].trade ? N.tokens[fresh.intent.receive] as import('../lib/swap.ts').Tok | undefined : undefined;
        const before = rcv ? await tokenBalance(rcv, owner).catch(() => undefined) : undefined;
        const quiet = stillWaiting(() => { if (st[i].state === 'sign') { st[i] = { ...st[i], note: TX_WAIT_NOTE }; setSteps([...st]); } });
        const answer = await eth.request({ method: 'eth_sendTransaction', params: [{ from: owner, to: t.to, data: t.data, value: '0x' + t.value.toString(16), chainId: '0x' + N.chainId.toString(16) }] }).finally(quiet)
          .catch((e: unknown) => { throw txRefusal(e, { sent: sentText(i, false), chainId: N.chainId }) ?? e; }); // NIGHT-2ac
        // NIGHT-2aa: a wallet that closed with null / '' / '0x' instead of a hash: say so now, never watch "null"
        const hash = txHashOf(answer);
        if (!hash) {
          st[i] = { ...st[i], state: 'failed', note: 'No transaction hash from the wallet.' }; setSteps([...st]);
          throw new WalletError(NO_HASH + (i + 1 < n ? ` Step ${i + 2} of ${n} was not sent.` : ''));
        }
        st[i] = { ...st[i], state: 'mining', hash, note: 'Waiting for the network.' }; setSteps([...st]);
        // NIGHT-2e: a sped-up or cancelled transaction gets a new hash; the step is judged by what it does
        const w = await watchTx(read, hash, owner, { waitMs: 15 * 60_000, slowMs: 180_000, open: () => open.current,
          onSlow: () => { st[i] = { ...st[i], note: slowNote(3) }; setSteps([...st]); } });
        if (w.state === 'done') { st[i] = { ...st[i], state: 'done', note: undefined }; setSteps([...st]); await bumpAsked(read, owner, N.chainId); continue; }
        if (w.state === 'reverted') { st[i] = { ...st[i], state: 'failed', note: 'Reverted onchain: nothing was swapped by this step.' }; setSteps([...st]); return; }
        if (w.state === 'unseen') {
          if (!open.current) return;
          st[i] = { ...st[i], state: 'failed', note: 'Not confirmed.' }; setSteps([...st]);
          throw new WalletError(unseenText(w, 15, 'tap Buy again') + (i + 1 < n ? ` Step ${i + 2} of ${n} was not sent.` : ''));
        }
        // replaced: an approval is judged by the allowance, the trade by the bought token arriving
        const ok = st[i].trade
          ? (rcv && before !== undefined ? await arrived(rcv, before, 5) : undefined)
          : await approvalLanded(read, t.to, owner, t.data);
        if (ok) { st[i] = { ...st[i], state: 'done', note: REPLACED_NOTE + (st[i].trade ? ' The tokens arrived.' : ' The approval is in place.'), hash: undefined }; setSteps([...st]); await bumpAsked(read, owner, N.chainId); continue; }
        st[i] = { ...st[i], state: 'failed', note: REPLACED_NOTE, hash: undefined }; setSteps([...st]);
        throw new WalletError(ok === undefined
          ? `${REPLACED_NOTE} r0 cannot tell whether it did the same. Check your wallet's activity list${i + 1 < n ? `; step ${i + 2} of ${n} was not sent` : ''}.`
          : `${REPLACED_NOTE} The new one did not do this step (it was probably a cancel)${st[i].trade ? ': nothing was swapped' : ''}.${i + 1 < n ? ` Step ${i + 2} of ${n} was not sent.` : ''} Tap Buy for a fresh quote if you still want it.`);
      }
    } catch (e: any) {
      // FIX-wallet4100: wallet errors in plain words; on 4100 the permission is asked again and the user taps again
      // (a transaction is never sent again by itself)
      const part = ' ' + sentText(sentSteps);
      const m = e instanceof WalletError && e.code !== 4100 ? e.message
        : isDeclined(e) || (walletCode(e) === undefined && /reject|denied|cancel/i.test(String(e?.message))) ? 'You declined in the wallet.' + part
        : walletCode(e) !== undefined ? (await afterTxError(eth, e, 'The wallet did not send it')).message : e?.message ?? String(e);
      setErr(m);
      setSteps((s) => s?.map((x) => (x.state === 'sign' ? { ...x, state: 'failed', note: 'Not sent.' } : x)));
    }
  }

  /** W-wallet-create: the trade in Coinbase Wallet's window (Base Account). The window opens at once; while it loads,
   *  the same fresh quote and checks as for any wallet run here, and the exact calls go to the window only if they
   *  pass. The user confirms there with their passkey; r0 never signs. */
  async function signBase() {
    if (!S || !q || !owner) return;
    const st: Step[] = [{ what: 'Trade', state: 'sign', note: 'Confirm it in the Coinbase Wallet window.' }];
    setSteps([...st]);
    let watch: { token: import('../lib/swap.ts').Tok; up: boolean; before: bigint } | undefined;
    try {
      const { sendCallsWithBaseAccount } = baseLib!;
      await sendCallsWithBaseAccount(owner as `0x${string}`, async () => {
        if (!N.test) throw new Error('Coinbase Wallet trades are on the test network only for now. Nothing was sent.');
        const fresh = await S.getQuote(await reader(), cur.current ?? intent, owner);
        const plan = S.buildPlan(fresh, owner, slip, undefined, builder);
        const moved = S.movedText(fresh, plan, q, S.buildPlan(q, owner, slip, undefined, builder));
        if (moved) { setQ(fresh); setQAt(Date.now()); recheckPrice(fresh); throw new Error(`The price moved since this card was shown: ${moved}. Nothing was sent. Check the new card, then sign again if you agree.`); }
        const stop = S.blockers(fresh, { capUsdc: cap, capOk: S.allowCovers(allowed, fresh, slip), slippageBps: slip, walletChainId: N.chainId, ageMs: 0, delegateOk });
        if (stop.length) { setQ(fresh); setQAt(Date.now()); recheckPrice(fresh); throw new Error(stop.join(' ')); }
        setQ(fresh); setQAt(Date.now()); recheckPrice(fresh);
        // How the device sees that it landed (Coinbase's own status service is not asked): the bought token arrives, or
        // for ETH bought, the paid token leaves (the network fee also comes out of ETH).
        const rt = N.tokens[fresh.intent.receive] as import('../lib/swap.ts').Tok, pt = N.tokens[fresh.intent.pay] as import('../lib/swap.ts').Tok;
        const token = rt.native ? pt : rt;
        watch = { token, up: !rt.native, before: await tokenBalance(token, owner) };
        { const rd = await reader(); await noteAsked((c) => rd(NET, c), { account: owner, chainId: N.chainId, what: askedWhat(fresh) }); }
        return { calls: plan.txs.map((t) => ({ to: t.to, data: t.data, value: '0x' + t.value.toString(16) })), allowTo: [S.NETS[NET].router, ...Object.values(S.NETS[NET].tokens).map((t) => t.address)] };
      });
      st[0] = { ...st[0], state: 'mining', note: 'Sent from Coinbase Wallet. Waiting for the network.' }; setSteps([...st]);
      const ok = await landed(watch!);
      st[0] = { ...st[0], state: ok ? 'done' : 'failed', note: ok ? 'Confirmed on the network.' : 'Not seen on the network after 3 minutes. Check Coinbase Wallet before trying again.' }; setSteps([...st]);
    } catch (e: any) {
      setErr(e?.message ?? String(e));
      setSteps((x) => x?.map((y) => (y.state === 'sign' ? { ...y, state: 'failed', note: 'Not sent.' } : y)));
    }
  }
  /** NIGHT-2f: the order in a few words, for the note kept while the wallet is asked */
  function askedWhat(x: Quote): string { return `${S!.sig(x.intent.amountIn, (N.tokens[x.intent.pay] as import('../lib/swap.ts').Tok).decimals)} ${x.intent.pay} to ${x.intent.receive} on ${N.test ? 'Base Sepolia' : 'Base'}`; }
  /** A fresh quote shown in a signing path gets its own price check (the card's checks are keyed by quote). */
  function recheckPrice(x: Quote) { setPc(undefined); checkPrice(x).then((c) => setPc({ ...c, key: x.at })).catch(() => setPc({ ok: false, key: x.at })); }
  function keepChecks(x: Quote, fsim?: { ok: boolean; why?: string }, fpc?: { ok: boolean; text?: string; usd?: Record<string, number> }) {
    if (fsim) setSim({ ...(fsim.ok ? { ok: true } : { ok: false, why: fsim.why }), key: x.at });
    if (fpc) setPc({ ...fpc, key: x.at }); else recheckPrice(x);
  }
  /** The pool's price against the second source, as { ok, text } for blockers and the card. */
  async function checkPrice(x: Quote): Promise<{ ok: boolean; text?: string; usd?: Record<string, number> }> {
    const P = await import('../lib/priceCheck.ts');
    const t = (await import('../lib/swap.ts')).NETS[NET].tokens; // not N: on the first quote the card's copy is not loaded yet
    const usd = await P.feedPrices(await reader(), [x.intent.pay, x.intent.receive]);
    const c = P.comparePrices(x, usd, { pay: t[x.intent.pay].decimals, receive: t[x.intent.receive].decimals });
    return { ok: c.ok, text: P.gapText(c, N.test), usd };
  }
  async function tokenBalance(t: import('../lib/swap.ts').Tok, who: string): Promise<bigint> {
    const call = t.native ? { method: 'eth_getBalance', params: [who, 'latest'] } : { method: 'eth_call', params: [{ to: t.address, data: '0x70a08231' + who.slice(2).toLowerCase().padStart(64, '0') }, 'latest'] };
    const [r] = await (await reader())(NET, [call]);
    if (typeof r?.result !== 'string') throw new Error('Could not read your balance through r0\'s relay. Nothing was sent.');
    return BigInt(r.result === '0x' ? 0 : r.result);
  }
  /** The bought token's balance went up since `before` (read `tries` times, 2 s apart). */
  async function arrived(t: import('../lib/swap.ts').Tok, before: bigint, tries: number): Promise<boolean | undefined> {
    let seen: bigint | undefined;
    for (let i = 0; i < tries; i++) {
      seen = await tokenBalance(t, owner!).catch(() => seen);
      if (seen !== undefined && seen > before) return true;
      if (i < tries - 1) await new Promise((ok) => setTimeout(ok, 2000));
    }
    return seen === undefined ? undefined : false;
  }
  async function landed(w: { token: import('../lib/swap.ts').Tok; up: boolean; before: bigint }): Promise<boolean> {
    for (let i = 0; i < 90; i++) {
      await new Promise((ok) => setTimeout(ok, 2000));
      const now = await tokenBalance(w.token, owner!).catch(() => undefined);
      if (now !== undefined && (w.up ? now > w.before : now < w.before)) return true;
    }
    return false;
  }
  /** W-wallet-create: "Create wallet" on the card. Coinbase Wallet's window opens from this tap; the user makes a Base
   *  Account with a passkey there (or signs in). Then the same card goes on with the same order. */
  async function createWallet() {
    setErr('');
    try {
      const w = await walletLib!.connectBase(); // opens the window inside this tap
      setWalletKind('base'); setOwner(w.address); setCreated(w.address);
      await quote(w.address);
    } catch (e: any) { setErr(e?.message ?? String(e)); }
  }

  async function explain() {
    if (!S || !q || !owner) return;
    const tx = await import('../lib/txExplain.ts');
    const plan = S.buildPlan(q, owner, slip, undefined, builder);
    const parts: string[] = [];
    for (const t of plan.txs) {
      const e = tx.parseInput(JSON.stringify({ to: t.to, data: t.data, value: '0x' + t.value.toString(16), chainId: N.chainId }), NET);
      parts.push(tx.explainText(e, { code: {}, source: {} }));
    }
    onExplain({ name: 'swap check', summary: `${q.intent.amount} ${q.intent.pay} → ${q.intent.receive} · ${plan.txs.length} transaction${plan.txs.length === 1 ? '' : 's'} · ${N.test ? 'Base Sepolia' : 'Base'}`,
      text: `Swap prepared on the user's device (${N.name}). The user chose the amount; nothing has been signed. The user asks what these transactions do and what could go wrong. Do not give buy or sell advice.\n\n` + S.cardLines(q, plan, slip).map(([k, v]) => `- ${k}: ${v}`).join('\n') + '\n\n' + parts.join('\n\n') });
  }

  if (!S) return <p class="small muted">Loading…</p>;
  const plan = q && owner ? S.buildPlan(q, owner, slip, undefined, builder) : undefined;
  const age = now - qAt;
  // The wallet's network is not a blocker here: signing asks the wallet to switch, and checks again after.
  const curSim = sim && q && sim.key === q.at ? sim : undefined;
  const curPc = pc && q && pc.key === q.at ? pc : undefined;
  const over = q ? S.overLimit(q, cap, slip, curPc?.usd) : undefined;
  const allowOnce = !!q && S.allowCovers(allowed, q, slip, curPc?.usd);
  // The limit is asked on its own (with "Allow this order"), not in the list of blockers.
  // SWAP-phone: the ETH-for-fee stop only for a plain browser wallet (a smart account may be sponsored or pay in tokens)
  const feeCheck = walletKind === 'browser' && atomic === false;
  const stop = q ? S.blockers(q, { capUsdc: cap, capOk: true, slippageBps: slip, ageMs: age, delegateOk, sim: curSim, price: curPc, feeCheck }).filter((x) => owner || !/^Simulating/.test(x)) : [];
  // W-trade-easy (6): not enough of the paying token: the button becomes a way to get some.
  const payTok = q ? (N.tokens[q.intent.pay] as import('../lib/swap.ts').Tok) : undefined;
  const short = !!q && !!plan && q.balance !== undefined && q.balance < (q.intent.out !== undefined ? S.maxInFor(q, slip) : q.intent.amountIn);
  // SWAP-phone: a stop said in the error line (from the last Buy tap) is not listed a second time
  const shortStop = (short ? stop.filter((x) => !/^Your wallet has /.test(x)) : stop).filter((x) => !err.includes(x));
  // SWAP-phone: too little ETH for the network fee: the button becomes a way to get some, like a short paying token
  const needEth = !!q && !short && feeCheck && !!S.feeShort(q);
  const feeNote = !q || short ? undefined : feeCheck ? S.feeTight(q) : S.feeShort(q) ? S.FEE_ELSEWHERE_NOTE(q) : S.feeTight(q);
  // A finished swap cannot be signed again from this card: another trade needs a new request.
  // NIGHT-2: once the trade step itself is done the card is finished, also when a later step (setting the approval
  // back to 0) was declined: Buy must not offer a second trade.
  const finished = !!steps?.length && (steps.every((x) => x.state === 'done') || steps.some((x) => x.trade && x.state === 'done'));
  const canSign = !asked && !!q && !!plan && (walletKind === 'browser' || (walletKind === 'base' && N.test && !!baseLib)) && stop.length === 0 && (!over || allowOnce) && !busy && !signing && !finished && !steps?.some((s) => s.state === 'sign' || s.state === 'mining');
  const sum = q && plan ? S.cardSummary(q, plan, usd) : undefined;
  const two = !!plan && plan.txs.length > 1 && atomic === false && walletKind === 'browser';
  const buy = q?.intent.pay === 'USDC' ? 'Buy' : 'Swap';
  return (
    <div class="swap-sheet">
      {note && <p class="small">{note}</p>}
      {!N.test && <p class="small warn-text"><b>Base mainnet: real funds.</b> Only ETH, USDC, cbBTC, cbETH and AERO, by fixed address.</p>}
      {!N.test && cfg.tradePreviewOn && <p class="small muted" role="note">Owner preview: Base mainnet swaps are on for this device only; everyone else sees the test network. To turn it off, open <span class="mono">#/trade-preview/off</span>.</p>}
      {!walletKind && walletLib && <div class="swap-nowallet">
        <p class="small">To trade, you need a wallet. The quote below works without one.</p>
        <div class="row"><button class="btn" onClick={createWallet}><Icon name="wallet" size={14} />Create wallet</button>{onAccount && <button class="btn ghost" onClick={onAccount}>I already have a wallet</button>}</div>
        {showWalletApps() && <p class="small">{WALLET_APPS.map((w) => <a class="link" href={w.href} rel="noopener noreferrer">{`Open in the ${w.name} app`}</a>)} <span class="muted">{WALLET_APP_NOTE}</span></p>}
        <CreateWalletLines />
      </div>}
      {created && <p class="small" role="status">Wallet ready: <span class="mono">{created.slice(0, 6)}…{created.slice(-4)}</span>. Your order is unchanged.</p>}
      {(walletKind === 'local' || walletKind === 'smart') && <p class="small warn-text">The wallet on this device pays for credits only; it does not sign trades. To trade, use Coinbase Wallet or a browser wallet: change it in Account (a wallet kept on this device is only removed when you choose). You can still see the quote.</p>}
      {walletKind === 'base' && !N.test && <p class="small warn-text">Coinbase Wallet trades are on the test network only for now.</p>}
      {sum && <div class="swap-short" aria-live="polite">
        <p class="swap-big">{sum.big}</p>
        <p class="small swap-sub"><span>{sum.bound}</span><span>{sum.fee}</span><span>{sum.net}</span></p>
      </div>}
      {q && !plan && <div class="swap-short">
        <p class="swap-big">{S.sig(q.intent.amountIn, (N.tokens[q.intent.pay] as import('../lib/swap.ts').Tok).decimals)} {q.intent.pay} {'→'} about {S.sig(q.amountOut, (N.tokens[q.intent.receive] as import('../lib/swap.ts').Tok).decimals)} {q.intent.receive}</p>
        <p class="small swap-sub"><span>{N.test ? 'Base Sepolia test' : 'Base'}</span></p>
      </div>}
      {/* Warnings stay here, never inside Details. */}
      {flags.length > 0 && <ul class="tx-flags">{flags.map((f) => <li class={`flag-${f.level}`}><span class="tx-pill">{f.level === 'danger' ? 'Danger' : 'Caution'}</span> {f.text}</li>)}</ul>}
      {!N.test && q?.ownerDelegate && <label class="small check warn-text"><input type="checkbox" checked={delegateOk} onChange={(e) => setDelegateOk((e.target as HTMLInputElement).checked)} /> <span>My account's delegation to <span class="mono">{q.ownerDelegate}</span> is my own setup. (A delegation signed on a phishing site lets its contract move what this swap sends you.)</span></label>}
      {!N.test && q && owner && <p class="small muted" role="status">{!curSim ? 'Simulating the trade on the latest Base state\u2026' : curSim.ok ? 'Simulated on the latest Base state: it works and delivers at least the minimum. Nothing was sent. When you tap the button, your wallet\u2019s own connection to Base checks the prices and the trade again before it asks you to sign.' : 'Simulation: it would not work. See below.'}</p>}
      {N.test && curPc && !curPc.ok && curPc.text && <p class="small warn-text swap-gap">{curPc.text}</p>}
      {over && q && plan && !finished && <div class="swap-over small warn-text" role="group" aria-label="Per-trade limit">
        <p>{over}</p>
        {allowOnce ? <p class="muted">Allowed for this order only.</p> : <button class="btn ghost" onClick={() => setAllowed(S.allowedValue(q, slip, curPc?.usd))}>{allowed !== undefined ? 'Allow this order at its new value' : 'Allow this order'}</button>}
      </div>}
      {shortStop.length > 0 && q && <ul class="small warn-text plain-list">{shortStop.map((x) => <li>{x}</li>)}</ul>}
      {!finished && feeNote && <p class="small muted" role="note">{feeNote}</p>}
      {short && payTok && <p class="small warn-text">{`Your wallet has ${S.sig(q!.balance!, payTok.decimals, 'down')} ${payTok.symbol}, not enough for this order.`}</p>}
      {asked && !finished && <div class="swap-asked small warn-text" role="alert"><p>{askedText(asked)}</p><button class="btn ghost" onClick={() => { void clearAsked(asked.account, asked.chainId); setAsked(undefined); }}>{ASKED_OK}</button></div>}
      {err && <p class="error" role="alert">{err}</p>}
      {steps && <ol class="swap-steps small">{steps.map((s) => <li class={`st-${s.state}`}>{s.what}: <b>{s.state === 'done' ? 'confirmed' : s.state === 'failed' ? 'failed' : s.state === 'mining' ? 'sent' : s.state === 'sign' ? 'waiting for your wallet' : 'next'}</b>{s.note && <> · {s.note}</>}{s.hash && <> · <a href={EXPLORER[NET] + s.hash} target="_blank" rel="noopener noreferrer">view</a></>}</li>)}</ol>}
      {finished && <p class="small" role="status">Done. To swap again, write a new request in the message box.</p>}
      {/* NIGHT-49b: always in the page, so its changes are read out */}
      <p class="sr-only" role="status">{stepSay(steps)}</p>
      <div class="row swap-actions">
        {short && payTok && !finished
          ? N.test
            ? <a class="btn" href={payTok.native ? FAUCET_ETH : FAUCET_USDC} target="_blank" rel="noopener noreferrer"><Icon name="wallet" size={14} />{`Get test ${payTok.symbol}`}</a>
            : <button class="btn" onClick={onAccount} disabled={!onAccount}><Icon name="wallet" size={14} />{`Add ${payTok.symbol}`}</button>
          : needEth && !finished
            ? N.test
              ? <a class="btn" href={FAUCET_ETH} target="_blank" rel="noopener noreferrer"><Icon name="wallet" size={14} />Get test ETH</a>
              : <button class="btn" onClick={onAccount} disabled={!onAccount}><Icon name="wallet" size={14} />Add ETH</button>
          : <button class="btn" disabled={!canSign} onClick={sign}><Icon name="wallet" size={14} />{buy}</button>}
        <button class="btn ghost" disabled={busy} onClick={() => quote()}>{busy ? 'Getting a quote…' : 'New quote'}</button>
      </div>
      {walletKind === 'base' && plan && !finished && !short && <p class="small muted">You confirm it once in the Coinbase Wallet window with your passkey{plan.txs.length > 1 ? ' (the exact approval and the trade together)' : ''}.</p>}
      {two && !finished && <p class="small muted">{`Your wallet asks twice: step 1 of ${plan!.txs.length} approves exactly what this order pays, step 2 is the trade.`}</p>}
      {/* NIGHT-2: outside Details, so a phone sees it before the wallet asks */}
      {walletKind === 'browser' && chainId !== undefined && chainId !== N.chainId && !finished && <p class="small muted">Your wallet is on {netName(chainId)}; Buy will ask it to switch to {N.name}.</p>}
      {walletKind === 'browser' && atomic && plan && plan.txs.length > 1 && !finished && <p class="small muted">One prompt in your wallet: the exact approval and the trade together, all or nothing.</p>}
      {short && payTok && N.test && <p class="small muted">{payTok.native ? 'Test ETH comes from a Base Sepolia faucet.' : "Test USDC comes from Circle's faucet: pick Base Sepolia and paste your address (Account has it, with a QR code)."} Test money has no value.</p>}
      <p class="small">Trades are public on Base.</p>
      <details class="swap-details">
        <summary>Details</summary>
        {q && plan && <dl class="swap-card">{S.cardLines(q, plan, slip).map(([k, v]) => <><dt>{k}</dt><dd>{v}</dd></>)}</dl>}
        {q && !plan && <p class="small">Quote: {q.intent.amount} {q.intent.pay} for about {Number((Number(q.amountOut) / 10 ** N.tokens[q.intent.receive].decimals).toPrecision(6))} {q.intent.receive} (pool fee {q.fee / 10_000}%).</p>}
        {q && plan && flags.length === 0 && <p class="small muted">Device checks of these transactions: nothing flagged (exact-amount approval, minimum amount out set).</p>}
        <div class="swap-limits">
          <label for="sw-slip">Slippage limit</label>
          <Select id="sw-slip" label="Slippage limit" value={slip} onChange={(v) => setSlip(Number(v))} options={SLIPS.map((x) => ({ value: x, label: `${x / 100}%` }))} />
        </div>
        <p class="small muted">{`Per-trade limit: ${cap ?? S.DEFAULT_CAP_USDC} USDC${cap ? '' : ' (default)'}; change it in Settings, Trades. An order above it asks first.`}</p>

        {!N.test && <label class="small check"><input type="checkbox" checked={builder} onChange={(e) => setBuilder((e.target as HTMLInputElement).checked)} /> Mark this trade as made through r0 (Base builder code bc_92a85pxr, added to the end of the swap's data). It changes nothing in the trade and r0 takes no fee.</label>}
        <p class="small muted">Amounts come from what you typed. You sign each transaction in your own wallet; r0 and the model never sign or send, and give no buy or sell advice.</p>
        <p class="small muted">Who sees what: the quote is read through r0's relay, so r0's server and its node provider see this quote request{owner ? ', and in a separate request your wallet address (for the balance)' : ''}, but not your IP address; your message stays on this device and the model does not see the order. Once you sign, the trade is public on {N.test ? 'the test network' : 'Base'}: anyone can see your address, the tokens and the amounts.{walletKind === 'base' ? ' Coinbase Wallet runs your wallet: Coinbase sees the trade, and its window sees your IP address.' : ''}</p>
        <p class="small muted">Quotes come from Uniswap v3 on {N.name}, read through r0's relay.{N.test ? ' Test tokens have no value; the pool price is not a market price.' : ' The price is this pool\u2019s, now; it can move before your transaction lands, down to the minimum shown.'}{usd ? ` The fee in dollars uses ETH's price from Chainlink's feed on Base (about ${Math.round(usd).toLocaleString('en-US')} USD).` : ''}</p>
        {plan && <button class="btn ghost" onClick={explain}>Ask the model to explain</button>}
      </details>
    </div>
  );
}

/** W-trade-easy (5): Settings, Trades. The per-trade limit lives in the encrypted vault; an order above it asks first on
 *  the trade card. */
export function TradeLimit() {
  const [cap, setCap] = useState<number>();
  const [draft, setDraft] = useState('');
  const [msg, setMsg] = useState('');
  const [D, setD] = useState<number>();
  useEffect(() => { (async () => {
    const s = await import('../lib/swap.ts'); setD(s.DEFAULT_CAP_USDC);
    const c = await (await import('../lib/vault.ts')).get<number>(CAP_KEY).catch(() => undefined);
    if (typeof c === 'number' && c > 0) { setCap(c); setDraft(String(c)); }
  })(); }, []);
  async function save() {
    const s = await import('../lib/swap.ts');
    if (s.thousands(draft)) { setMsg('Write the limit without a comma, for example 1000.'); return; }
    const n = Number(latinDigits(draft).trim().replace(',', '.'));
    if (!(n > 0) || n > 1_000_000) { setMsg('Enter a limit in USDC, more than 0.'); return; }
    await (await import('../lib/vault.ts')).put(CAP_KEY, n); setCap(n); setMsg(`Saved: ${n} USDC.`);
  }
  async function reset() { await (await import('../lib/vault.ts')).del(CAP_KEY).catch(() => {}); setCap(undefined); setDraft(''); setMsg('Back to the default.'); }
  return (
    <div class="trade-limit">
      <label class="small" for="trade-cap">Per-trade limit (USDC). An order above it asks once on its card before you can sign. Now: {cap ?? D} USDC{cap ? '' : ' (default)'}.</label>
      <div class="row"><input id="trade-cap" {...CODE_FIELD} inputMode="decimal" enterkeyhint="done" value={draft} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} placeholder={D ? String(D) : ''} onInput={(e) => setDraft((e.target as HTMLInputElement).value)} /><button class="btn ghost" onClick={save}>Save</button>{cap && <button class="btn ghost" onClick={reset}>Use the default</button>}</div>
      {msg && <p class="small muted" role="status">{msg}</p>}
    </div>
  );
}

let ethUsdAt = 0, ethUsdVal: number | undefined;
/** ETH's USD price from Chainlink's feed on Base, read through the relay at most every 5 minutes (no address in the
 *  request), for the fee in dollars. */
async function cachedEthUsd(cfg: Config): Promise<number | undefined> {
  if (ethUsdVal && Date.now() - ethUsdAt < 300_000) return ethUsdVal;
  const { relayReader } = await import('../lib/walletInsight.ts');
  const v = (await (await import('../lib/priceCheck.ts')).feedPrices(relayReader(cfg) as unknown as import('../lib/swap.ts').Reader, ['ETH'])).ETH;
  if (v) { ethUsdVal = v; ethUsdAt = Date.now(); }
  return v;
}
