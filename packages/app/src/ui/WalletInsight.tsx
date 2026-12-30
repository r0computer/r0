// W1: wallet insight sheet. Reads public data for one address through r0's relay and attaches a plain report to the
// message. Read-only: nothing is signed or sent, and no key or recovery phrase is ever asked for.
import { useTextField } from './useTyping.ts';
import { CODE_FIELD } from '../lib/typing.ts';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Config } from '../lib/api.ts';
import { getWallet } from '../lib/wallet.ts';
import { parseAddress, gatherInsight, insightText, insightSummary, noChainText, relayReader, short, formatUnits, NFT_NOT_CHECKED, type Reader } from '../lib/walletInsight.ts';
import { Icon } from './icons.tsx';
import type { SourceChecker } from '../lib/txExplain.ts';
import { Select } from './Select.tsx';
import { SendForm } from './SendForm.tsx';
import { Rows, type SRow } from './Rows.tsx';
import { Sheet } from './Sheet.tsx';
import { useBrowserEth } from '../lib/browserWallet.ts';

export interface WalletReport { name: string; text: string; summary: string; /** W2: which question to suggest */ kind?: 'address' | 'tx' | 'token' | 'approvals' | 'stock' }

export function WalletSheet({ cfg, onAttach, onClose, reader, source, shielded }: { cfg: Config; onAttach: (r: WalletReport) => void; onClose: () => void; reader?: Reader; source?: SourceChecker; /** K1: the chat's model is a Shielded one */ shielded?: boolean }) {
  // screens2: the address check first (what most people open this for), the other checks as rows below it; each row
  // opens its page in the same sheet with a back arrow. The dialog keeps the name "Wallet" on every page.
  const [mode, setMode] = useState<'' | 'approvals' | 'tx' | 'token' | 'stock' | 'book' | 'send'>('');
  const [pre, setPre] = useState<string>();
  const NAMES = { approvals: 'Approvals', tx: 'A transaction or signature', token: 'A token', stock: 'A tokenized stock', book: 'Address book', send: 'Send' } as const;
  const rows: SRow[] = (['approvals', 'tx', 'token', 'stock', 'book', ...(cfg.walletActions ? ['send' as const] : [])] as const).map((id) => ({ id, name: NAMES[id] }));
  return (
    <Sheet title={mode ? NAMES[mode] : 'Wallet'} label="Wallet" onClose={onClose} onBack={mode ? () => setMode('') : undefined}>
    <div class={`wallet-sheet${mode ? ' spage' : ''}`}>
      {!mode ? <>
        <h3 class="sgroup">An address</h3>
        <AddressForm cfg={cfg} onAttach={onAttach} reader={reader} initial={pre} key={pre} />
        <h3 class="sgroup">Other checks</h3>
        <Rows rows={rows} open={(id) => setMode(id as typeof mode)} />
      </>
        : mode === 'tx' ? <TxForm cfg={cfg} onAttach={onAttach} reader={reader} source={source} />
        : mode === 'approvals' ? <ApprovalsForm cfg={cfg} onAttach={onAttach} reader={reader} source={source} />
        : mode === 'stock' ? <StockForm cfg={cfg} onAttach={onAttach} shielded={shielded} />
        : mode === 'send' && cfg.walletActions ? <SendForm cfg={cfg} reader={reader} />
        : mode === 'token' ? <TokenForm cfg={cfg} onAttach={onAttach} reader={reader} source={source} />
        : <BookTab onCheck={(a) => { setPre(a); setMode(''); }} />}
    </div>
    </Sheet>
  );
}

// W2: decode a pasted transaction or signature request on this device; show the device's checks right away, then
// attach the report so the model can explain it. Never signs or sends.
function TxForm({ cfg, onAttach, reader, source }: { cfg: Config; onAttach: (r: WalletReport) => void; reader?: Reader; source?: SourceChecker }) {
  const [text, setText] = useState('');
  const [chain, setChain] = useState<import('../lib/txExplain.ts').Chain>('base');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [res, setRes] = useState<{ report: WalletReport; flags: import('../lib/txExplain.ts').Flag[]; chainName?: string; note?: string; moves?: { title: string; lines: string[] }; addrs: { a: string; role: string; what: string; name?: string; label?: string; known?: string }[] }>();

  // A result belongs to the text it was made from: when the text or the network changes meanwhile, it is dropped.
  const run = useRef(0);
  useEffect(() => () => { run.current = -1; }, []);
  const [isHash, setIsHash] = useState(false);
  const changed = () => { run.current++; setBusy(false); setErr(''); setRes(undefined); };

  async function check(e?: Event, asHash = isHash) {
    e?.preventDefault();
    const id = ++run.current;
    setErr(''); setRes(undefined);
    const tx = await import('../lib/txExplain.ts');
    let x: import('../lib/txExplain.ts').Explained;
    try { x = tx.parseInput(text, chain, { txHash: asHash }); } catch (y: any) { setErr(y.message); return; }
    setBusy(true);
    try {
      // W-suite A1: a transaction hash becomes that transaction; then what would move (or what moved)
      const rd = tx.asReader(reader ?? relayReader(cfg));
      x = await tx.resolveTxHash(x, text, rd);
      const book = await import('../lib/addressBook.ts');
      const own = await book.known().catch(() => []);
      const labels: Record<string, string> = Object.fromEntries(own.map((o) => [o.address.toLowerCase(), o.label]));
      await tx.simulate(x, rd, labels);
      const f = await tx.lookUp(x, tx.asReader(reader ?? relayReader(cfg)), source ?? tx.relaySource(cfg));
      f.labels = labels;
      await tx.flagImitations(x, own);
      if (id !== run.current) return;
      const flags = tx.sortedFlags(x);
      setRes({ report: { name: `check ${x.kind === 'typed-data' || x.kind === 'message' || x.kind === 'blind-hash' ? 'signature' : 'transaction'}`, text: tx.explainText(x, f), summary: tx.explainSummary(x), kind: 'tx' },
        flags, moves: x.moves && { title: x.mined ? 'What it did (from its receipt)' : 'Simulation (latest state, nothing sent)', lines: x.moves }, chainName: x.chain && tx.CHAINS.find((c) => c.id === x.chain)?.name, note: [f.readError && `Address checks missing: ${f.readError.replace(/[.!?]$/, '')}.`, x.chainNote && `${x.chainNote[0].toUpperCase()}${x.chainNote.slice(1)}.`].filter(Boolean).join(' ') || undefined,
        addrs: [...new Map(x.addresses.map(([a, role]) => [a.toLowerCase(), role])).entries()].slice(0, 8).map(([a, role]) => ({ a, role,
          what: f.code[a] === 'contract' ? (f.source[a] === 'none' ? 'contract, source not published' : f.source[a] === 'exact' || f.source[a] === 'match' ? 'contract, source published' : 'contract, source not checked') : f.code[a] === 'plain' ? 'plain address' : f.code[a] === 'delegated' ? 'delegated account' : 'not checked',
          name: f.names?.[a]?.name, label: f.labels?.[a], known: tx.knownName(a) })) });
    } catch (y: any) { if (id === run.current) setErr(y.message || 'Checking failed.'); }
    finally { if (id === run.current) setBusy(false); }
  }

  return (
    <form class="tx-form" onSubmit={check}>
      <p class="small">Paste what a site or wallet asks you to sign: a transaction, calldata, typed data (EIP-712), a message, a signed raw transaction, or the hash of a transaction already sent. Your device decodes it; the model then explains it. r0 never signs or sends anything.</p>
      <label for="tx-in">Transaction or signature request</label>
      <textarea id="tx-in" class="mono" rows={6} {...CODE_FIELD} placeholder='0x… or {"method":"eth_signTypedData_v4", …}' value={text}
        onInput={(e) => { setText((e.target as HTMLTextAreaElement).value); changed(); }} aria-invalid={!!err} aria-describedby={err ? 'tx-err' : undefined} />
      <label class="small check"><input type="checkbox" checked={isHash} onChange={(e) => { setIsHash((e.target as HTMLInputElement).checked); changed(); }} /> This is a transaction hash (looked up on Base and Ethereum through r0's relay). A private key looks the same: never paste one.</label>
      <label for="tx-chain">Network (used when the request does not name one)</label>
      <Select id="tx-chain" label="Network" value={chain} onChange={(v) => { setChain(v as any); changed(); }}
        options={[{ value: 'base', label: 'Base' }, { value: 'ethereum', label: 'Ethereum' }, { value: 'base-sepolia', label: 'Base Sepolia (test network)' }]} />
      {err && <p id="tx-err" class="error" role="alert">{err}</p>}
      {/* NIGHT-2b: the same choice as the tick box above, next to the refusal, so a phone user need not scroll back up */}
      {err && !isHash && /^This is a single 32-byte value/.test(err) && <div class="row"><button class="btn ghost" type="button" disabled={busy} onClick={() => { setIsHash(true); void check(undefined, true); }}>It is a transaction hash: look it up</button></div>}
      {!res && <div class="row"><button class="btn" type="submit" disabled={busy || !text.trim()}><Icon name="shield" size={14} />{busy ? 'Checking…' : 'Check on this device'}</button></div>}
      {res && (
        <div class="tx-result" role="status">
          <p><b>{res.report.summary}</b>{res.chainName && <span class="muted"> · {res.chainName}</span>}</p>
          {res.flags.length ? <ul class="tx-flags">{res.flags.map((f) => <li class={`flag-${f.level}`}><span class="tx-pill">{f.level === 'danger' ? 'Danger' : f.level === 'warn' ? 'Caution' : 'Note'}</span> {f.text}</li>)}</ul>
            : <p class="small muted">Nothing flagged by the device checks. They cover known patterns only; read the explanation too.</p>}
          {res.moves && <><p class="small"><b>{res.moves.title}</b></p><ul class="tx-moves small">{res.moves.lines.map((l) => <li>{l}</li>)}</ul></>}
          {res.addrs.length > 0 && <ul class="tx-addrs small">{res.addrs.map((x) => <li><span class="muted">{x.role}</span> <span class="mono">{x.a}</span>{x.label && <> · <b>{x.label}</b> <span class="muted">(your label)</span></>}{x.known && <> · <b>{x.known}</b></>}{x.name && <> · <b>{x.name}</b></>} <span class="muted">· {x.what}</span></li>)}</ul>}
          {res.addrs.some((x) => x.name) && <p class="small muted">Names are shown only when they point back to the same address. A name says who set it up, not that it is safe.</p>}
          {res.addrs.some((x) => x.known) && <p class="small muted">Contract names such as Permit2 come from r0's short fixed list of well-known contracts, matched by exact address. A well-known contract can still be used against you: what matters is what you allow it to do.</p>}
          {res.note && <p class="small muted">{res.note}</p>}
          <div class="row"><button class="btn" type="button" onClick={() => onAttach(res.report)}><Icon name="doc" size={14} />Attach and ask the model</button></div>
        </div>
      )}
      <ul class="small muted plain-list">
        <li>Decoding happens on your device with a fixed list of well-known functions; nothing is looked up in outside signature databases.</li>
        <li>Your device asks through r0's relay whether the addresses involved are contracts and whether their source is published. The relay sees your IP but not the addresses; the node and the source registry see r0's server, not you.</li>
        <li>A single 32-byte value is refused unless you tick that it is a transaction hash (a private key looks the same), and recovery phrases are always refused before anything is read. Never paste a key.</li>
        <li>Requests from a connected wallet: wallets do not pass another site's pending request to r0, so copy it from the site or the wallet's details view.</li>
      </ul>
    </form>
  );
}

// W-suite A2: facts about a token contract, read on this device through r0's relay; the sell is only simulated.
function TokenForm({ cfg, onAttach, reader, source }: { cfg: Config; onAttach: (r: WalletReport) => void; reader?: Reader; source?: SourceChecker }) {
  const [text, setText] = useState('');
  const [chain, setChain] = useState<'base' | 'ethereum'>('base');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [res, setRes] = useState<{ report: WalletReport; r: import('../lib/tokenCheck.ts').TokenReport }>();
  const run = useRef(0);
  useEffect(() => () => { run.current = -1; }, []);
  const changed = () => { run.current++; setBusy(false); setErr(''); setRes(undefined); };
  async function check(e?: Event) {
    e?.preventDefault();
    const id = ++run.current;
    setErr(''); setRes(undefined);
    const [tc, tx] = await Promise.all([import('../lib/tokenCheck.ts'), import('../lib/txExplain.ts')]);
    let a: string;
    try { a = tc.parseToken(text); } catch (y: any) { setErr(y.message); return; }
    setBusy(true);
    try {
      const r = await tc.checkToken(chain, a, tx.asReader(reader ?? relayReader(cfg)), source ?? tx.relaySource(cfg));
      if (id !== run.current) return;
      setRes({ r, report: { name: `token ${r.symbol ?? short(a)}`, text: tc.tokenText(r), summary: tc.tokenSummary(r), kind: 'token' } });
    } catch (y: any) { if (id === run.current) setErr(y.message || 'Checking failed.'); }
    finally { if (id === run.current) setBusy(false); }
  }
  const order = { danger: 0, warn: 1, info: 2 } as const;
  return (
    <form class="tx-form token-form" onSubmit={check}>
      <p class="small">Paste a token's contract address. Your device reads public facts about it: who controls it, whether its code can change, its published source, its age, its pools, and whether a small sell works in a simulation. Facts only: r0 does not say whether to buy or sell.</p>
      <label for="tok-in">Token contract address</label>
      <input id="tok-in" class="mono" {...CODE_FIELD} placeholder="0x…" value={text}
        onInput={(e) => { setText((e.target as HTMLInputElement).value); changed(); }} aria-invalid={!!err} aria-describedby={err ? 'tok-err' : undefined} />
      <label for="tok-chain">Network</label>
      <Select id="tok-chain" label="Network" value={chain} onChange={(v) => { setChain(v as any); changed(); }} options={[{ value: 'base', label: 'Base' }, { value: 'ethereum', label: 'Ethereum' }]} />
      {err && <p id="tok-err" class="error" role="alert">{err}</p>}
      {!res && <div class="row"><button class="btn" type="submit" disabled={busy || !text.trim()}><Icon name="shield" size={14} />{busy ? 'Checking\u2026' : 'Check on this device'}</button></div>}
      {res && (
        <div class="tx-result" role="status">
          <p><b>{res.report.summary}</b></p>
          {res.r.flags.length ? <ul class="tx-flags">{[...res.r.flags].sort((x, y) => order[x.level] - order[y.level]).map((f) => <li class={`flag-${f.level}`}><span class="tx-pill">{f.level === 'danger' ? 'Danger' : f.level === 'warn' ? 'Caution' : 'Note'}</span> {f.text}</li>)}</ul>
            : <p class="small muted">Nothing flagged by the device checks. They cover a few known patterns only.</p>}
          <ul class="tx-facts small">{res.r.facts.map((f) => <li><span class="muted">{f.label}:</span> <span class={/^0x[0-9a-fA-F]{40}$/.test(f.value) ? 'mono' : ''}>{f.value}</span></li>)}</ul>
          <div class="row"><button class="btn" type="button" onClick={() => onAttach(res.report)}><Icon name="doc" size={14} />Attach and ask the model</button></div>
        </div>
      )}
      <ul class="small muted plain-list">
        <li>The sell is a simulation on a copy of the latest state: a small amount is moved out of the token's own pool to an address no one holds and sold back. Nothing is signed or sent.</li>
        <li>Holders, locked liquidity and other exchanges are not checked and stay "unknown". A clean result does not make a token safe.</li>
        <li>The relay sees your IP but not the token; the node and the source registry see r0's server, not you.</li>
      </ul>
    </form>
  );
}

// W-suite A4: the approvals an address gave, on screen, each spender checked. B1: with cfg.walletActions (off until
// TRADE GO) each active row gets Revoke: approve(spender, 0) signed in the user's own browser wallet (lib/revoke.ts).
function ApprovalsForm({ cfg, onAttach, reader, source }: { cfg: Config; onAttach: (r: WalletReport) => void; reader?: Reader; source?: SourceChecker }) {
  const [addr, setAddr] = useState('');
  const [mine, setMine] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  type Row = { chain: string; cid: import('../lib/walletInsight.ts').ChainId; a: import('../lib/walletInsight.ts').Approval; label?: string; name?: string; src: string };
  // B1: per row (by chain:token:spender) what the revoke is doing or how it ended
  const [rv, setRv] = useState<Record<string, { busy?: boolean; note?: string; bad?: boolean; done?: boolean }>>({});
  const [owner, setOwner] = useState('');
  const revokeOn = !!cfg.walletActions;
  const eth = useBrowserEth() as import('../lib/walletAsk.ts').Eth | undefined;
  const rowKey = (r: Row) => `${r.cid}:${r.a.token}:${r.a.spender}`;
  async function revoke(r: Row) {
    const k = rowKey(r), id = run.current;
    if (!eth || rv[k]?.busy) return;
    // a new address or a closed sheet drops what this run would still say
    const put = (v: { busy?: boolean; note?: string; bad?: boolean; done?: boolean }) => { if (run.current === id) setRv((o) => ({ ...o, [k]: v })); };
    put({ busy: true, note: 'Checking the wallet, the network and today\u2019s allowance\u2026' });
    try {
      const R = await import('../lib/revoke.ts');
      const res = await R.revokeApproval(eth, reader ?? relayReader(cfg), owner, r.cid, r.a, { onStep: (_s, note) => note && put({ busy: true, note }), open: () => run.current === id });
      const done = res.state === 'already' || ((res.state === 'done' || res.state === 'replaced') && res.after === 0n);
      if (done) { r.a.amount = 0n; r.a.active = false; r.a.unlimited = false; }
      put({ done, note: R.resultText(res, r.a.tokenName, r.cid), bad: !done && res.state !== 'unseen' && !(res.state === 'replaced' && res.after === undefined) });
    } catch (x: any) { put({ bad: true, note: x?.message ?? String(x) }); }
  }
  const [res, setRes] = useState<{ rows: Row[]; report: WalletReport; notes: string[] }>();
  useEffect(() => { getWallet().then((w) => setMine(w?.address)).catch(() => {}); }, []);
  const run = useRef(0);
  useEffect(() => () => { run.current = -1; }, []);
  const changed = () => { run.current++; setBusy(false); setErr(''); setRes(undefined); };
  async function check(e?: Event) {
    e?.preventDefault();
    const id = ++run.current;
    setErr(''); setRes(undefined);
    let a: string;
    try { a = await parseAddress(addr); } catch (x: any) { setErr(x.message); return; }
    setBusy(true);
    try {
      const [wi, book, tx] = await Promise.all([import('../lib/walletInsight.ts'), import('../lib/addressBook.ts'), import('../lib/txExplain.ts')]);
      const x = await gatherInsight(reader ?? relayReader(cfg), a);
      x.labels = await book.labels().catch(() => ({}));
      await wi.addImitations(x, await book.known());
      if (id !== run.current) return;
      if (!x.chains.some((c) => c.ok)) { setErr(noChainText(x.chains)); return; }
      const check = source ?? tx.relaySource(cfg);
      const src: Record<string, string> = {};
      for (const c of x.chains) {
        const contracts = [...new Set(c.approvals.filter((p) => p.spenderKind === 'contract').map((p) => p.spender))];
        if (!contracts.length) continue;
        const got = await check(c.chain, contracts).catch(() => contracts.map((address) => ({ address, match: 'unknown' as const })));
        for (const g of got) src[`${c.chain}:${g.address.toLowerCase()}`] = g.match === 'exact' || g.match === 'match' ? 'source published' : g.match === 'none' ? 'source NOT published' : 'source not checked';
      }
      if (id !== run.current) return;
      const KIND = { contract: 'contract', plain: 'plain address', delegated: 'delegated account' } as const;
      // Riskiest first: active (or unknown), then unlimited, then spenders that are not contracts.
      const rank = (p: import('../lib/walletInsight.ts').Approval) => (p.active || p.amount === undefined ? 4 : 0) + (p.unlimited ? 2 : 0) + (p.spenderKind && p.spenderKind !== 'contract' ? 1 : 0);
      const rows: Row[] = x.chains.flatMap((c) => c.approvals.map((p) => ({ chain: wi.CHAIN_NAME[c.chain], cid: c.chain, a: p, label: x.labels?.[p.spender.toLowerCase()], name: x.names?.[p.spender.toLowerCase()]?.name,
        src: p.spenderKind === 'contract' ? src[`${c.chain}:${p.spender.toLowerCase()}`] ?? 'source not checked' : p.spenderKind ? KIND[p.spenderKind] : 'not read' })))
        
        .sort((p, q) => rank(q.a) - rank(p.a));
      const text = insightText(x) + '\n\n## Spender source check (approvals view)\n' + (rows.length ? rows.map((r) => `- ${r.chain} ${r.a.tokenName} -> ${r.a.spender}: ${r.src}`).join('\n') : '- no approvals found');
      const active = rows.filter((r) => r.a.active).length;
      setOwner(a); setRv({});
      setRes({ rows, notes: x.risks, report: { name: `approvals ${short(a)}`, text, summary: `approvals · ${active} active${x.risks.length ? ` · ${x.risks.length} flag${x.risks.length === 1 ? '' : 's'}` : ''}`, kind: 'approvals' } });
    } catch (x: any) { if (id === run.current) setErr(x.message || 'Reading the chain failed.'); }
    finally { if (id === run.current) setBusy(false); }
  }
  // B1: revokes done here after the read count in the header and go with the report, so the model is not told an
  // allowance is still active that the user just set to zero
  const revokedNow = (x: NonNullable<typeof res>) => x.rows.filter((r) => rv[rowKey(r)]?.done);
  const report = (x: NonNullable<typeof res>): WalletReport => {
    const done = revokedNow(x);
    if (!done.length) return x.report;
    const active = x.rows.filter((r) => r.a.active).length;
    return { ...x.report, summary: `approvals · ${active} active · ${done.length} revoked just now`,
      text: x.report.text + '\n\n## Revoked from this device after the read (allowance read back as 0)\n' + done.map((r) => `- ${r.chain} ${r.a.tokenName} -> ${r.a.spender}`).join('\n') };
  };
  const amount = (a: import('../lib/walletInsight.ts').Approval) => a.amount === undefined ? 'could not be read: may still be active' : !a.active ? 'no longer active' : a.unlimited ? `unlimited ${a.tokenName}` : `${formatUnits(a.amount, a.decimals)} ${a.tokenName}`;
  return (
    <form class="tx-form approvals-form" onSubmit={check}>
      <p class="small">Which contracts and addresses may take tokens from an address, and how much. {revokeOn ? 'Revoke sets one allowance to zero with a transaction you sign in your own wallet; r0 never signs.' : 'Read-only; revoking will need your signature in your own wallet and is not offered here yet.'}</p>
      <label for="ap-addr">Address (Base and Ethereum)</label>
      <input id="ap-addr" class="mono" {...CODE_FIELD} placeholder="0x\u2026" value={addr} maxLength={60}
        onInput={(e) => { setAddr((e.target as HTMLInputElement).value); changed(); }} aria-invalid={!!err} aria-describedby={err ? 'ap-err' : undefined} />
      {mine && <div class="quick-picks"><button type="button" class="link" disabled={busy} onClick={() => { setAddr(mine); changed(); }}>Use my r0 wallet ({short(mine)})</button></div>}
      {err && <p id="ap-err" class="error" role="alert">{err}</p>}
      {!res && <div class="row"><button class="btn" type="submit" disabled={busy || !addr.trim()}><Icon name="shield" size={14} />{busy ? 'Reading\u2026' : 'Check approvals'}</button></div>}
      {res && (
        <div class="tx-result" role="status">
          <p><b>{report(res).summary}</b></p>
          {res.notes.length > 0 && <ul class="tx-flags">{res.notes.map((n) => <li class="flag-warn"><span class="tx-pill">Check</span> {n}</li>)}</ul>}
          {revokedNow(res).length > 0 && res.notes.length > 0 && <p class="small muted">The checks above were read before your revoke. Check the address again to read them anew.</p>}
          {res.rows.length ? <ul class="tx-facts small ap-list">{res.rows.map((r) => <li class={r.a.active || r.a.amount === undefined ? 'ap-on' : 'ap-off'}>
            <b>{amount(r.a)}</b> <span class="muted">on {r.chain} to</span> <span class="mono">{r.a.spender}</span>
            {r.a.spenderName && <> · <b>{r.a.spenderName}</b></>}{r.label && <> · <b>{r.label}</b> <span class="muted">(your label)</span></>}{r.name && <> · <b>{r.name}</b></>} <span class="muted">· {r.src}</span>
            {revokeOn && (() => {
              const s = rv[rowKey(r)], id = `rv-${rowKey(r).replace(/[^a-z0-9]/gi, '')}`;
              return <>
                {eth && (r.a.active || r.a.amount === undefined) && !s?.done && <div class="row"><button type="button" class="btn ghost small" disabled={!!s?.busy} aria-describedby={s ? id : undefined}
                  aria-label={`Revoke ${r.a.tokenName} on ${r.chain} for ${r.a.spender}`} onClick={() => revoke(r)}>{s?.busy ? 'Revoking\u2026' : 'Revoke'}</button></div>}
                {s?.note && <p id={id} class={s.bad ? 'error small' : 'small'} role={s.bad ? 'alert' : 'status'}>{s.note}</p>}
              </>;
            })()}
          </li>)}</ul> : <p class="small muted">No approvals of the listed tokens found in the searched period. NFT permissions were not checked (see below).</p>}
          <div class="row"><button class="btn" type="button" onClick={() => onAttach(report(res))}><Icon name="doc" size={14} />Attach and ask the model</button></div>
        </div>
      )}
      <ul class="small muted plain-list">
        <li>Approvals of a fixed list of common tokens: those found in recent blocks, plus the current allowance of the usual routers and Permit2, whenever it was given. The amount is today's, not the one first approved.</li>
        <li>{NFT_NOT_CHECKED}</li>
        {revokeOn ? <li>Revoke builds one transaction only: approve(spender, 0) on the listed token. Your wallet must be the checked address; r0 tries it on a copy of the chain first, your wallet asks you, and the allowance is read back after.{!eth && ' To revoke here, open r0 in your wallet app\u2019s browser.'}</li>
          : <li>Revoke: soon. It will be a transaction you sign in your own wallet; r0 will never sign for you.</li>}
        <li>The relay sees your IP but not the address; the node and the source registry see r0's server, not you.</li>
      </ul>
    </form>
  );
}

// K1: facts about a Coinbase tokenized stock from keldrin, fetched by r0's server. Off until the user turns it on.
function StockForm({ cfg, onAttach, shielded }: { cfg: Config; onAttach: (r: WalletReport) => void; shielded?: boolean }) {
  const [on, setOn] = useState<boolean>();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [res, setRes] = useState<{ s: import('../lib/stockCheck.ts').StockCheck; report: WalletReport; page?: string }>();
  const run = useRef(0);
  useEffect(() => { import('../lib/vault.ts').then((v) => v.get<boolean>('stocks-data-on')).then((x) => setOn(x === true)).catch(() => setOn(false)); return () => { run.current = -1; }; }, []);
  const toggle = async (v: boolean) => { setOn(v); await (await import('../lib/vault.ts')).put('stocks-data-on', v).catch(() => {}); };
  const changed = () => { run.current++; setBusy(false); setErr(''); setRes(undefined); };
  async function check(e?: Event) {
    e?.preventDefault();
    const id = ++run.current;
    setErr(''); setRes(undefined);
    const k = await import('../lib/stockCheck.ts');
    let q: string;
    try { q = k.parseStock(text); } catch (y: any) { setErr(y.message); return; }
    setBusy(true);
    try {
      const s = await k.fetchStock(cfg, q);
      if (id !== run.current) return;
      setRes({ s, page: k.stockPage(s), report: { name: `stock ${s.resolved.symbol ?? q}`, text: k.stockText(q, s), summary: k.stockSummary(s), kind: 'stock' } });
    } catch (y: any) { if (id === run.current) setErr(y.message || 'The lookup failed.'); }
    finally { if (id === run.current) setBusy(false); }
  }
  if (on === undefined) return <p class="small muted">Loading\u2026</p>;
  const sent = text.trim() ? text.trim().replace(/^\$/, '') : 'the ticker or address you type';
  return (
    <form class="tx-form stock-form" onSubmit={check}>
      <p class="small">Facts about a tokenized stock on Base (the ones Coinbase issues): is the token the real one, its official NAV and how fresh it is, the market session, onchain prices and liquidity, and upcoming corporate actions. The data comes from keldrin, a separate service. Facts only: no advice.</p>
      <label class="small check"><input type="checkbox" checked={on} onChange={(e) => toggle((e.target as HTMLInputElement).checked)} /> <span>Use stock data (keldrin). Off by default. r0's server asks keldrin for you, so keldrin never sees your network address.</span></label>
      {on && <>
        <label for="st-in">Ticker or token address</label>
        <input id="st-in" class="mono" {...CODE_FIELD} autocapitalize="characters" placeholder="NVDA" value={text} maxLength={42}
          onInput={(e) => { setText((e.target as HTMLInputElement).value); changed(); }} aria-invalid={!!err} aria-describedby={err ? 'st-err' : undefined} />
        <p class="small muted">Sent: only <b class="mono">{sent}</b>, through r0's relay to r0's server, then to keldrin. Nothing else from your chat.</p>
        {err && <p id="st-err" class="error" role="alert">{err}</p>}
        {!res && <div class="row"><button class="btn" type="submit" disabled={busy || !text.trim()}><Icon name="search" size={14} />{busy ? 'Looking up\u2026' : 'Look up'}</button></div>}
        {res && (
          <div class="tx-result" role="status">
            <p><b>{res.report.summary}</b></p>
            <ul class="tx-facts small">{res.s.check.checks.map((c) => <li class={`flag-${c.result === 'fail' ? 'danger' : c.result === 'review' || c.result === 'unknown' ? 'warn' : 'info'}`}><span class="muted">{c.id}:</span> <b>{c.result === 'review' ? 'needs review' : c.result}</b> {c.detail}</li>)}</ul>
            <p class="small muted">Source: keldrin{res.page && <> · <a href={res.page} target="_blank" rel="noopener noreferrer">its page for this stock</a></>} · read at {res.s.fetchedAt.slice(0, 16).replace('T', ' ')} UTC. Not an oracle; the DEX price is an onchain pool, not the exchange price.</p>
            {shielded ? <p class="small warn-text">Stock data goes to Verified models only. Switch this chat to a Verified model to attach it.</p>
              : <div class="row"><button class="btn" type="button" onClick={() => onAttach(res.report)}><Icon name="doc" size={14} />Attach and ask the model</button></div>}
          </div>
        )}
      </>}
    </form>
  );
}

function AddressForm({ cfg, onAttach, reader, initial }: { cfg: Config; onAttach: (r: WalletReport) => void; reader?: Reader; initial?: string }) {
  const [addr, setAddr] = useState(initial ?? '');
  const [saved, setSaved] = useState<import('../lib/addressBook.ts').Entry[]>([]);
  useEffect(() => { import('../lib/addressBook.ts').then((b) => b.list()).then(setSaved).catch(() => {}); }, []);
  const [mine, setMine] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { getWallet().then((w) => setMine(w?.address)).catch(() => {}); }, []);

  // Closing the sheet while it reads means "never mind": nothing is attached to whatever chat is open by then.
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  async function read(e?: Event) {
    e?.preventDefault();
    setErr('');
    let a: string;
    try { a = await parseAddress(addr); } catch (x: any) { setErr(x.message); return; }
    setBusy(true);
    try {
      const x = await gatherInsight(reader ?? relayReader(cfg), a);
      if (!alive.current) return;
      x.labels = Object.fromEntries(saved.map((e) => [e.address.toLowerCase(), e.label]));
      await (await import('../lib/walletInsight.ts')).addImitations(x, await (await import('../lib/addressBook.ts')).known());
      if (!alive.current) return;
      if (!x.chains.some((c) => c.ok)) { setErr(noChainText(x.chains)); return; }
      onAttach({ name: `wallet ${x.labels?.[a.toLowerCase()] ?? x.names?.[a.toLowerCase()]?.name ?? short(a)}`, text: insightText(x), summary: insightSummary(x), kind: 'address' });
    } catch (x: any) { setErr(x.message || 'Reading the chain failed.'); }
    finally { setBusy(false); }
  }

  return (
    <form class="wallet-form" onSubmit={read}>
      <p class="small">Ask the model about any address: balances, activity, approvals and risks. Read-only: r0 never asks for a private key or recovery phrase, and nothing is signed or sent.</p>
      <label for="w-addr">Address (Base and Ethereum)</label>
      <input id="w-addr" class="mono" {...CODE_FIELD} placeholder="0x…" value={addr} maxLength={60} readOnly={busy}
        onInput={(e) => { setAddr((e.target as HTMLInputElement).value); setErr(''); }} aria-invalid={!!err} aria-describedby={err ? 'w-err' : undefined} />
      {(mine || saved.length > 0) && <div class="quick-picks">
        {mine && <button type="button" class="link" disabled={busy} onClick={() => { setAddr(mine); setErr(''); }}>Use my r0 wallet ({short(mine)})</button>}
        {saved.slice(0, 8).map((e) => <button type="button" class="link" disabled={busy} onClick={() => { setAddr(e.address); setErr(''); }}>{e.label} ({short(e.address)})</button>)}
      </div>}
      {err && <p id="w-err" class="error" role="alert">{err}</p>}
      <div class="row">
        <button class="btn" type="submit" disabled={busy || !addr.trim()}><Icon name="wallet" size={14} />{busy ? 'Reading…' : 'Read and attach'}</button>
      </div>
      <ul class="small muted plain-list">
        <li>Your device asks through r0's relay: the public node that answers sees r0's server, not your IP; the relay sees your IP but not the address.</li>
        <li>The report is attached to your message and reaches the model only inside the encrypted message to the enclave. r0 does not store it.</li>
        <li>The numbers come from a public node and are not proven onchain on this device. Only a fixed list of common tokens and recent approvals are checked.</li>
      </ul>
    </form>
  );
}

// W5: address book. Kept in the encrypted vault and passed on by encrypted sync and backups. Labels appear in wallet
// reports and transaction checks as "your label"; notes stay on your devices.
function BookTab({ onCheck }: { onCheck: (address: string) => void }) {
  const tf = useTextField();
  type Entry = import('../lib/addressBook.ts').Entry;
  const [items, setItems] = useState<Entry[]>();
  const [edit, setEdit] = useState<{ id?: string; address: string; label: string; note: string }>();
  const [err, setErr] = useState('');
  const [confirm, setConfirm] = useState<string>();
  const book = () => import('../lib/addressBook.ts');
  const load = async () => setItems(await (await book()).list());
  useEffect(() => { load().catch(() => setItems([])); }, []);
  async function save(e: Event) {
    e.preventDefault(); setErr('');
    try { await (await book()).save(edit!); setEdit(undefined); await load(); } catch (x: any) { setErr(x.message); }
  }
  if (!items) return <p class="small muted">Loading…</p>;
  if (edit) return (
    <form class="book-form" onSubmit={save}>
      <label for="bk-addr">Address</label>
      <input id="bk-addr" class="mono" {...CODE_FIELD} placeholder="0x…" maxLength={60} value={edit.address} onInput={(e) => { setEdit({ ...edit, address: (e.target as HTMLInputElement).value }); setErr(''); }} />
      <label for="bk-label">Label</label>
      <input id="bk-label" {...tf} maxLength={60} value={edit.label} placeholder="For example: cold wallet" onInput={(e) => { setEdit({ ...edit, label: (e.target as HTMLInputElement).value }); setErr(''); }} />
      <label for="bk-note">Note (stays on your devices)</label>
      <textarea id="bk-note" {...tf} rows={3} maxLength={1000} value={edit.note} onInput={(e) => setEdit({ ...edit, note: (e.target as HTMLTextAreaElement).value })} />
      {err && <p class="error" role="alert">{err}</p>}
      <div class="row"><button class="btn" type="submit">Save</button><button class="btn ghost" type="button" onClick={() => { setEdit(undefined); setErr(''); }}>Cancel</button></div>
    </form>
  );
  return (
    <div class="book">
      <p class="small">Your saved addresses, encrypted in this device's vault (and on your other devices through encrypted sync, if it is on). Labels show up in wallet reports and transaction checks; notes stay with you.</p>
      {items.length === 0 ? <p class="small muted">No saved addresses yet.</p> : (
        <ul class="book-list">{items.map((e) => (
          <li>
            <div><b>{e.label}</b> <span class="mono small">{e.address}</span></div>
            {e.note && <div class="small muted book-note">{e.note}</div>}
            {confirm === e.id
              ? <div class="row small">Delete this address? <button class="link danger" onClick={async () => { await (await book()).remove(e.id); setConfirm(undefined); await load(); }}>Delete</button><button class="link" onClick={() => setConfirm(undefined)}>Keep</button></div>
              : <div class="row small"><button class="link" onClick={() => onCheck(e.address)}>Check</button><button class="link" onClick={() => setEdit({ id: e.id, address: e.address, label: e.label, note: e.note ?? '' })}>Edit</button><button class="link danger" onClick={() => setConfirm(e.id)} aria-label={`Delete ${e.label}`}>Delete</button></div>}
          </li>))}
        </ul>)}
      <div class="row"><button class="btn" onClick={() => setEdit({ address: '', label: '', note: '' })}><Icon name="wallet" size={14} />Add an address</button></div>
    </div>
  );
}
