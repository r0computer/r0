// W7: swap from chat, Base Sepolia (test network) only. The chip reads a swap from what the user typed; the sheet shows
// a quote and a confirmation card; the user signs each transaction in their own browser wallet. r0 and the model never
// sign, never send, never choose the amount, and give no buy or sell advice.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Config } from '../lib/api.ts';
import type { Intent, Quote, Plan } from '../lib/swap.ts';
import { Icon } from './icons.tsx';
import { Select } from './Select.tsx';

const CAP_KEY = 'swap-cap';
const SLIPS = [10, 50, 100, 300];
const EXPLORER = { 'base-sepolia': 'https://sepolia.basescan.org/tx/', base: 'https://basescan.org/tx/' } as const;

/** Under the message box: appears when the draft reads as a swap ("buy 100 USDC of ETH"). Nothing happens until the
 *  user taps it. */
export function SwapChip({ draft, onOpen, mainnet, untyped }: { draft: string; onOpen: (i: Intent) => void; /** W-trade: only when the gateway offers it (TRADE GO) */ mainnet?: boolean; /** the draft holds pasted or transcribed text */ untyped?: boolean }) {
  const [r, setR] = useState<import('../lib/swap.ts').ParseResult>();
  useEffect(() => {
    if (!/^\s*(please\s+)?(buy|swap|sell|convert|exchange|trade)\b/i.test(draft)) { setR(undefined); return; }
    let live = true;
    import('../lib/swap.ts').then((s) => { if (live) setR(s.parseIntent(draft, mainnet ? 'base' : 'base-sepolia')); });
    return () => { live = false; };
  }, [draft, mainnet]);
  if (!r) return null;
  if (!('error' in r) && r.intent.net === 'base' && untyped) return <div class="chip notice swap-chip" role="status"><span><Icon name="wallet" size={14} />This swap text was pasted or transcribed. On Base, type the swap yourself, so an answer, a page or a file cannot word a trade for you.</span></div>;
  if ('error' in r) return <div class="chip notice swap-chip" role="status"><span><Icon name="wallet" size={14} />{r.error}</span></div>;
  return (
    <div class="chip notice swap-chip" role="status">
      <span><Icon name="wallet" size={14} />This reads as a swap of {r.intent.amount} {r.intent.pay} for {r.intent.receive}{r.intent.net === 'base' ? ' on Base. Real funds' : '. Test network only'}; you sign in your own wallet.</span>
      <button class="link" onClick={() => onOpen(r.intent)}>Get a quote</button>
    </div>
  );
}

type Step = { what: string; state: 'wait' | 'sign' | 'mining' | 'done' | 'failed'; hash?: string; note?: string };

export function SwapSheet({ cfg, intent, onExplain }: { cfg: Config; intent: Intent; onExplain: (r: { name: string; text: string; summary: string }) => void }) {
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
  const [capDraft, setCapDraft] = useState('');
  const [chainId, setChainId] = useState<number>();
  const [steps, setSteps] = useState<Step[]>();
  const [flags, setFlags] = useState<import('../lib/txExplain.ts').Flag[]>([]);
  const [signing, setSigning] = useState(false);
  // W-trade (mainnet): the simulation of the current plan, the user's confirmation of their own delegation, and the
  // builder code (on by default, said on the card, can be turned off).
  const [sim, setSim] = useState<{ ok: boolean; why?: string; key: string }>();
  const [delegateOk, setDelegateOk] = useState(false);
  const [builder, setBuilder] = useState(true);
  // The refs change at once, the state only with the next render: a double click must not start two swaps, and a
  // closed card must not open another wallet prompt.
  const running = useRef(false), open = useRef(true);
  const eth = (globalThis as any).ethereum;
  const NET = intent.net ?? 'base-sepolia';
  const N = S?.NETS[NET] ?? { chainId: NET === 'base' ? 8453 : 84532, name: NET === 'base' ? 'Base' : 'Base Sepolia (test network)', test: NET !== 'base', tokens: {} as Record<string, { decimals: number }> };

  const reader = async () => { const { relayReader } = await import('../lib/walletInsight.ts'); return relayReader(cfg) as unknown as import('../lib/swap.ts').Reader; };

  async function quote(o = owner) {
    setErr(''); setBusy(true);
    try {
      const s = S ?? (await import('../lib/swap.ts'));
      const x = await s.getQuote(await reader(), intent, o);
      setQ(x); setQAt(Date.now()); setNow(Date.now()); setSim(undefined);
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
      if (typeof c === 'number' && c > 0) { setCap(c); setCapDraft(String(c)); }
      const w = await (await import('../lib/wallet.ts')).getWallet().catch(() => undefined);
      setWalletKind(w?.kind === 'browser' && w.via === 'base' ? 'base' : w?.kind); setOwner(w?.address);
      if (w?.kind === 'browser' && eth) { try { setChainId(parseInt(await eth.request({ method: 'eth_chainId' }), 16)); } catch { /* unknown */ } }
      await quote(w?.address);
    })();
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => { open.current = false; clearInterval(t); };
  }, []);
  useEffect(() => { if (q && owner) quote(); }, [slip, builder]);

  async function saveCap() {
    if (S?.thousands(capDraft)) { setErr('Write the limit without a comma, for example 1000.'); return; }
    const n = Number(capDraft.replace(',', '.'));
    if (!(n > 0) || n > 1_000_000) { setErr('Enter your per-trade limit in USDC, more than 0.'); return; }
    await (await import('../lib/vault.ts')).put(CAP_KEY, n); setCap(n); setErr('');
  }

  async function waitReceipt(hash: string): Promise<boolean> {
    const read = await reader();
    for (let i = 0; i < 90; i++) {
      const [r] = await read(NET, [{ method: 'eth_getTransactionReceipt', params: [hash] }]).catch(() => [{} as any]);
      const st = (r?.result as any)?.status;
      if (st === '0x1') return true;
      if (st === '0x0') return false;
      await new Promise((ok) => setTimeout(ok, 2000));
    }
    throw new Error('No confirmation after 3 minutes. Check the transaction in your wallet.');
  }

  async function sign() {
    if (running.current) return;
    running.current = true; setSigning(true);
    try { await signSteps(); } finally { running.current = false; setSigning(false); }
  }

  async function signSteps() {
    if (!S || !q || !owner) return;
    setErr('');
    if (!eth) { setErr('No browser wallet found in this browser.'); return; }
    try {
      const [acct] = await eth.request({ method: 'eth_requestAccounts' });
      if (String(acct).toLowerCase() !== owner.toLowerCase()) throw new Error(`Switch your browser wallet to ${owner}, the wallet connected in Account.`);
      let cid = parseInt(await eth.request({ method: 'eth_chainId' }), 16);
      if (cid !== N.chainId) { await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x' + N.chainId.toString(16) }] }); cid = parseInt(await eth.request({ method: 'eth_chainId' }), 16); }
      setChainId(cid);
      if (cid !== N.chainId) throw new Error(`Your wallet is not on ${N.name}. Nothing was sent.`);
      // A fresh quote right before signing, so the minimum amount out matches the pool now.
      const fresh = await S.getQuote(await reader(), intent, owner);
      const plan = S.buildPlan(fresh, owner, slip, undefined, builder);
      // The user agreed to the card they saw: if the pool now gives less than that card's minimum, stop and show the new
      // card instead of signing a lower minimum than the one on screen.
      const shown = S.buildPlan(q, owner, slip, undefined, builder);
      if (plan.minOut < shown.minOut) {
        setQ(fresh); setQAt(Date.now()); setSim(undefined);
        if (!N.test) S.simulatePlan(await reader(), fresh, plan, owner).then((r) => setSim({ ...(r.ok ? { ok: true } : { ok: false, why: r.why }), key: fresh.at })).catch(() => {});
        throw new Error(`The price moved since this card was shown: you would now get at least ${S.formatAmount(fresh, plan.minOut)} instead of ${S.formatAmount(q, shown.minOut)}. Nothing was sent. Check the new card, then sign again if you agree.`);
      }
      // Mainnet: the fresh plan is simulated again; it must work before the wallet is asked.
      const fsim = N.test ? undefined : await S.simulatePlan(await reader(), fresh, plan, owner).catch((e) => ({ ok: false as const, why: String(e?.message ?? e).slice(0, 80) }));
      const stop = S.blockers(fresh, { capUsdc: cap, slippageBps: slip, walletChainId: cid, ageMs: 0, delegateOk, sim: fsim && (fsim.ok ? { ok: true } : { ok: false, why: fsim.why }) });
      if (stop.length) { setQ(fresh); setQAt(Date.now()); throw new Error(stop.join(' ')); }
      setQ(fresh); setQAt(Date.now());
      const st: Step[] = plan.txs.map((t) => ({ what: t.what, state: 'wait' }));
      setSteps([...st]);
      for (let i = 0; i < plan.txs.length; i++) {
        if (!open.current) return; // the card was closed: nothing more is asked of the wallet
        const t = plan.txs[i];
        st[i] = { ...st[i], state: 'sign', note: 'Confirm it in your wallet.' }; setSteps([...st]);
        const hash = await eth.request({ method: 'eth_sendTransaction', params: [{ from: owner, to: t.to, data: t.data, value: '0x' + t.value.toString(16), chainId: '0x' + N.chainId.toString(16) }] });
        st[i] = { ...st[i], state: 'mining', hash, note: 'Waiting for the network.' }; setSteps([...st]);
        const ok = await waitReceipt(hash);
        st[i] = { ...st[i], state: ok ? 'done' : 'failed', note: ok ? undefined : 'Reverted onchain: nothing was swapped by this step.' }; setSteps([...st]);
        if (!ok) return;
      }
    } catch (e: any) {
      const m = e?.code === 4001 || /reject|denied|cancel/i.test(String(e?.message)) ? 'You rejected it in your wallet. Nothing more was sent.' : e?.message ?? String(e);
      setErr(m);
      setSteps((s) => s?.map((x) => (x.state === 'sign' ? { ...x, state: 'failed', note: 'Not sent.' } : x)));
    }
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
    onExplain({ name: 'swap check', summary: `${q.intent.amount} ${q.intent.pay} -> ${q.intent.receive} · ${plan.txs.length} transaction${plan.txs.length === 1 ? '' : 's'} · ${N.test ? 'Base Sepolia' : 'Base'}`,
      text: `Swap prepared on the user's device (${N.name}). The user chose the amount; nothing has been signed. The user asks what these transactions do and what could go wrong. Do not give buy or sell advice.\n\n` + S.cardLines(q, plan, slip).map(([k, v]) => `- ${k}: ${v}`).join('\n') + '\n\n' + parts.join('\n\n') });
  }

  if (!S) return <p class="small muted">Loading…</p>;
  const plan = q && owner ? S.buildPlan(q, owner, slip, undefined, builder) : undefined;
  const age = now - qAt;
  // The wallet's network is not a blocker here: signing asks the wallet to switch, and checks again after.
  const curSim = sim && q && sim.key === q.at ? sim : undefined;
  const stop = q ? S.blockers(q, { capUsdc: cap, slippageBps: slip, ageMs: age, delegateOk, sim: curSim }).filter((x) => owner || !/^Simulating/.test(x)) : [];
  // A finished swap cannot be signed again from this card: another trade needs a new request.
  const finished = !!steps?.length && steps.every((x) => x.state === 'done');
  const canSign = !!q && !!plan && walletKind === 'browser' && stop.length === 0 && !busy && !signing && !finished && !steps?.some((s) => s.state === 'sign' || s.state === 'mining');
  return (
    <div class="swap-sheet">
      {N.test ? <p class="small">Test network only ({N.name}). Amounts come from what you typed. You sign each transaction in your own wallet; r0 and the model never sign or send, and give no buy or sell advice.</p>
        : <p class="small warn-text"><b>Base mainnet: real funds.</b> Amounts come from what you typed. You sign each transaction in your own wallet; r0 and the model never sign or send, and give no buy or sell advice. Only ETH, USDC, cbBTC, cbETH and AERO, by fixed address.</p>}
      {walletKind !== 'browser' && <p class="small warn-text">{walletKind ? 'Swaps are signed in a browser wallet; signing with the wallet connected or created in r0: soon.' : 'No wallet connected.'} Connect a browser wallet in Account to sign. You can still see the quote.</p>}
      {q && plan && <dl class="swap-card">{S.cardLines(q, plan, slip).map(([k, v]) => <><dt>{k}</dt><dd>{v}</dd></>)}</dl>}
      {q && !plan && <p class="small">Quote: {q.intent.amount} {q.intent.pay} for about {Number((Number(q.amountOut) / 10 ** N.tokens[q.intent.receive].decimals).toPrecision(6))} {q.intent.receive} (pool fee {q.fee / 10_000}%).</p>}
      {flags.length > 0 && <ul class="tx-flags">{flags.map((f) => <li class={`flag-${f.level}`}><span class="tx-pill">{f.level === 'danger' ? 'Danger' : 'Caution'}</span> {f.text}</li>)}</ul>}
      {q && plan && flags.length === 0 && <p class="small muted">Device checks of these transactions: nothing flagged (exact-amount approval, minimum amount out set).</p>}
      <div class="swap-limits">
        <label for="sw-cap">Per-trade limit (USDC)</label>
        <div class="row"><input id="sw-cap" inputMode="decimal" value={capDraft} placeholder="for example 20" onInput={(e) => setCapDraft((e.target as HTMLInputElement).value)} /><button class="btn ghost" onClick={saveCap}>{cap ? 'Change' : 'Set'}</button></div>
        <label for="sw-slip">Slippage limit</label>
        <Select id="sw-slip" label="Slippage limit" value={slip} onChange={(v) => setSlip(Number(v))} options={SLIPS.map((x) => ({ value: x, label: `${x / 100}%` }))} />
      </div>
      {walletKind === 'browser' && chainId !== undefined && chainId !== N.chainId && <p class="small muted">Your wallet is on another network; signing will ask it to switch to {N.name}.</p>}
      {!N.test && q?.ownerDelegate && <label class="small check warn-text"><input type="checkbox" checked={delegateOk} onChange={(e) => setDelegateOk((e.target as HTMLInputElement).checked)} /> <span>My account's delegation to <span class="mono">{q.ownerDelegate}</span> is my own setup. (A delegation signed on a phishing site lets its contract move what this swap sends you.)</span></label>}
      {!N.test && <label class="small check"><input type="checkbox" checked={builder} onChange={(e) => setBuilder((e.target as HTMLInputElement).checked)} /> Mark this trade as made through r0 (Base builder code bc_92a85pxr, added to the end of the swap's data). It changes nothing in the trade and r0 takes no fee.</label>}
      {!N.test && q && owner && <p class="small muted" role="status">{!curSim ? 'Simulating the trade on the latest Base state\u2026' : curSim.ok ? 'Simulated on the latest Base state: it works and delivers at least the minimum. Nothing was sent.' : 'Simulation: it would not work. See below.'}</p>}
      {stop.length > 0 && q && <ul class="small warn-text plain-list">{stop.map((x) => <li>{x}</li>)}</ul>}
      {err && <p class="error" role="alert">{err}</p>}
      {steps && <ol class="swap-steps small">{steps.map((s) => <li class={`st-${s.state}`}>{s.what}: <b>{s.state === 'done' ? 'confirmed' : s.state === 'failed' ? 'failed' : s.state === 'mining' ? 'sent' : s.state === 'sign' ? 'waiting for your wallet' : 'next'}</b>{s.note && <> · {s.note}</>}{s.hash && <> · <a href={EXPLORER[NET] + s.hash} target="_blank" rel="noopener noreferrer">view</a></>}</li>)}</ol>}
      {finished && <p class="small" role="status">Done. To swap again, write a new request in the message box.</p>}
      <div class="row">
        <button class="btn" disabled={!canSign} onClick={sign}><Icon name="wallet" size={14} />Sign in my wallet{plan ? ` (${plan.txs.length} transaction${plan.txs.length === 1 ? '' : 's'})` : ''}</button>
        <button class="btn ghost" disabled={busy} onClick={() => quote()}>{busy ? 'Getting a quote…' : 'New quote'}</button>
        {plan && <button class="btn ghost" onClick={explain}>Ask the model to explain</button>}
      </div>
      <p class="small muted">Quotes come from Uniswap v3 on {N.name}, read through r0's relay.{N.test ? ' Test tokens have no value; the pool price is not a market price.' : ' The price is this pool\u2019s, now; it can move before your transaction lands, down to the minimum shown.'}</p>
    </div>
  );
}
