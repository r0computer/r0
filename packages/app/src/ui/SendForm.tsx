// W-suite B2: the Send tab of the Wallet sheet (only with cfg.walletActions, off until TRADE GO). The user types or
// picks the recipient and types the amount; nothing from the chat fills it. Review shows the full address and every
// note; Send asks the user's own browser wallet. lib/sendFunds.ts holds the rules. While a send runs, the form is
// locked: an edit must never drop the screen of a transaction the wallet may still send.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Config } from '../lib/api.ts';
import { relayReader, type Reader } from '../lib/walletInsight.ts';
import type { Recipient, Asset } from '../lib/sendFunds.ts';
import { Icon } from './icons.tsx';
import { Select } from './Select.tsx';
import { useBrowserEth } from '../lib/browserWallet.ts';
import { useTextField } from './useTyping.ts';
import { CODE_FIELD } from '../lib/typing.ts';

export function SendForm({ cfg, reader }: { cfg: Config; reader?: Reader }) {
  const [book, setBook] = useState<{ address: string; label: string }[]>([]);
  const [pick, setPick] = useState('');
  const [to, setTo] = useState('');
  const [asset, setAsset] = useState<Asset>('USDC');
  const [amount, setAmount] = useState('');
  const [rev, setRev] = useState<{ to: Recipient; amount: bigint; text: string; usd?: number; max: number; again: string }>();
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [done, setDone] = useState<{ text: string; hash: string; ok: boolean }>();
  // NIGHT-2ad: a send or trade asked of this wallet by a page that was closed before the wallet answered, and sent since
  const [asked, setAsked] = useState<import('../lib/openTrade.ts').Asked & { text: string }>();
  const run = useRef(0);
  /** NIGHT-2y: the amount came from All: another asset clears it (500 USDC must not become 500 ETH) */
  const fromAll = useRef(false);
  // the Review button goes away with the card: focus moves to the card, so it does not fall out of the sheet
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (rev) cardRef.current?.focus(); }, [rev]);
  const eth = useBrowserEth() as import('../lib/walletAsk.ts').Eth | undefined;
  useEffect(() => { import('../lib/addressBook.ts').then((b) => b.known()).then(setBook).catch(() => {}); return () => { run.current = -1; }; }, []);
  const changed = () => { run.current++; setAsked(undefined); setRev(undefined); setChecked(false); setErr(''); setNote(''); setDone(undefined); setBusy(false); };
  const read = () => reader ?? relayReader(cfg);

  async function review(e?: Event) {
    e?.preventDefault();
    const id = ++run.current;
    setErr(''); setRev(undefined); setDone(undefined); setChecked(false);
    try {
      const S = await import('../lib/sendFunds.ts');
      const amt = S.parseAmount(amount, S.ASSETS[asset].decimals);
      setBusy(true);
      const picked = book.find((b) => b.address === pick);
      const r = await S.resolveRecipient(read(), to, book, picked);
      // NIGHT-2t: the amount in dollars on the review card (0.5 vs 5 ETH is hard to see), and the 100 USD limit said
      // there, before the address is compared, instead of after Send
      const usd = await S.usdValue(read(), asset, amt).catch(() => undefined);
      if (id !== run.current) return;
      setRev({ to: r, amount: amt, text: `${S.formatAmount(amt, S.ASSETS[asset].decimals)} ${asset}`, usd, max: S.MAX_USD, again: S.sentBefore(r.address) });
      if (eth) void lookAsked(id);
    } catch (x: any) { if (id === run.current) setErr(x?.message ?? String(x)); }
    finally { if (id === run.current) setBusy(false); }
  }

  // NIGHT-2y: the whole balance (ETH: less what the fee needs; at most 99 USD's worth), read from the wallet's account
  async function all() {
    if (!eth || busy) return;
    changed(); const id = run.current;
    setBusy(true); setNote('Reading your balance\u2026');
    try {
      const S = await import('../lib/sendFunds.ts'), { walletAccount } = await import('../lib/walletAsk.ts');
      const w = await S.wholeAmount(read(), asset, await walletAccount(eth));
      if (id !== run.current) return;
      setAmount(S.formatAmount(w.amount, S.ASSETS[asset].decimals)); fromAll.current = true; setNote(w.note);
    } catch (x: any) { if (id === run.current) { setErr(x?.message ?? String(x)); setNote(''); } }
    finally { if (id === run.current) setBusy(false); }
  }

  /** NIGHT-2ad: the wallet's account without a prompt (eth_accounts); a note left by a dead page shows above Send */
  async function lookAsked(id: number) {
    try {
      const [a] = (await eth!.request({ method: 'eth_accounts' })) as string[];
      if (typeof a !== 'string') return;
      const O = await import('../lib/openTrade.ts'), r = read();
      const n = await O.askedSince((c) => r('base', c), a, 8453);
      if (id === run.current) setAsked(n && { ...n, text: O.askedText(n) });
    } catch { /* no note: nothing blocks */ }
  }

  async function send() {
    if (!rev || !eth || busy) return;
    const id = run.current;
    setBusy(true); setErr(''); setNote('Checking the wallet, the network, the limit and your balance\u2026');
    try {
      const S = await import('../lib/sendFunds.ts');
      const r = await S.sendFunds(eth, read(), { asset, amount: rev.amount, to: rev.to }, { onStep: (_s, n) => { if (n && id === run.current) setNote(n); }, open: () => id === run.current });
      if (id !== run.current) return;
      S.rememberSend({ to: rev.to.address, asset, amount: rev.amount, at: Date.now(), hash: r.hash, state: r.state, arrived: r.state === 'replaced' ? r.arrived : undefined });
      setDone({ text: S.sendResultText(r, rev.text), hash: r.hash, ok: r.state === 'done' || (r.state === 'replaced' && r.arrived === true) }); setNote('');
    } catch (x: any) { if (id === run.current) { setErr(x?.message ?? String(x)); setNote(''); } }
    finally {
      if (id === run.current) {
        setBusy(false);
        // the send ended inside the page: r0 showed what happened, the note goes
        const a = await (eth!.request({ method: 'eth_accounts' }) as Promise<string[]>).catch(() => [] as string[]);
        if (typeof a[0] === 'string') void import('../lib/openTrade.ts').then((O) => O.clearAsked(a[0], 8453));
      }
    }
  }

  const S = rev?.to;
  return (
    <form class="tx-form send-form" onSubmit={review}>
      {book.length > 0 && <Select id="send-book" label="From your address book" disabled={busy} value={pick} onChange={(v) => { setPick(v); if (v) setTo(''); changed(); }}
        options={[{ value: '', label: 'None: type below' }, ...book.map((b) => ({ value: b.address, label: `${b.label} (${b.address.slice(0, 6)}\u2026${b.address.slice(-4)})` }))]} />}
      {!pick && <>
        <label for="send-to">To: full address, Basename or ENS name</label>
        <input id="send-to" class="mono" {...CODE_FIELD} placeholder="0x\u2026 or name.base.eth" value={to} maxLength={70} disabled={busy}
          onInput={(e) => { setTo((e.target as HTMLInputElement).value); changed(); }} />
      </>}
      <Select id="send-asset" label="Asset" disabled={busy} value={asset} onChange={(v) => { setAsset(v as Asset); if (fromAll.current) { setAmount(''); fromAll.current = false; } changed(); }} options={[{ value: 'USDC', label: 'USDC' }, { value: 'ETH', label: 'ETH' }]} />
      <div class="row send-amount-head"><label for="send-amount">Amount</label>
        {eth && <button type="button" class="link small" id="send-all" disabled={busy} onClick={() => void all()}>All</button>}</div>
      <input id="send-amount" inputMode="decimal" {...CODE_FIELD} placeholder={asset === 'ETH' ? '0.01' : '10'} value={amount} maxLength={32} disabled={busy}
        onInput={(e) => { setAmount((e.target as HTMLInputElement).value); fromAll.current = false; changed(); }} aria-invalid={!!err && !rev} aria-describedby={err ? 'send-err' : undefined} />
      {!rev && note && <p class="small" role="status">{note}</p>}
      {!rev && <div class="row"><button class="btn" type="submit" disabled={busy || !amount.trim() || (!pick && !to.trim())}><Icon name="shield" size={14} />{busy ? 'Checking\u2026' : 'Review'}</button></div>}
      {rev && S && (
        <div class="tx-result send-card" role="group" aria-label="Review the send" tabIndex={-1} ref={cardRef}>
          <p><b>Send {rev.text} on Base</b>{rev.usd !== undefined && asset !== 'USDC' && <span class="muted"> (about {usdText(rev.usd)} USD)</span>}</p>
          <p class="small">To {S.label ? <><b>{S.label}</b> <span class="muted">(your label)</span></> : S.name ? <b>{S.name}</b> : 'this address'}{S.knownName && <> · <b>{S.knownName}</b> <span class="muted">(checked both ways)</span></>}{S.name && S.bothWays && <span class="muted"> (checked both ways)</span>}:</p>
          <p class="mono send-addr" aria-label={`Full address ${S.address}`}>{/* NIGHT-47b: a group never breaks across lines */}{['0x', ...S.address.slice(2).match(/.{1,4}/g)!].map((g, i) => <>{i ? ' ' : ''}<span>{g}</span></>)}</p>
          {S.block ? <p class="error" role="alert">{S.block}</p> : rev.usd !== undefined && rev.usd > rev.max ? <p class="error" role="alert">{rev.text} is about {usdText(rev.usd)} USD, above r0's limit of {rev.max} USD per send. Nothing was sent. Send less, or use your wallet app directly.</p> : <>
            {rev.again && !done && <p class="error small" role="alert">{rev.again}</p>}
            {S.notes.length > 0 && <ul class="tx-flags">{S.notes.map((n) => <li class="flag-warn"><span class="tx-pill">Check</span> {n}</li>)}</ul>}
            <ul class="small muted plain-list">
              <li>Limit: at most 100 USD per send, priced by Chainlink's feed on Base. The network fee is paid in ETH by your wallet.</li>
              <li>A send cannot be undone. r0 cannot get it back.</li>
            </ul>
            {!done && <>
              <label class="check"><input type="checkbox" checked={checked} disabled={busy} onChange={(e) => setChecked((e.target as HTMLInputElement).checked)} /> I compared the full address with the one the recipient gave me</label>
              {asked && <div class="swap-asked small warn-text" role="alert"><p>{asked.text}</p><button type="button" class="btn ghost" onClick={() => { void import('../lib/openTrade.ts').then((O) => O.clearAsked(asked.account, asked.chainId)); setAsked(undefined); }}>I checked my wallet</button></div>}
              {eth ? <div class="row"><button class="btn" type="button" disabled={!checked || busy || !!asked} onClick={send}><Icon name="send" size={14} />{busy ? 'Sending\u2026' : 'Send from my wallet'}</button>
                <button class="btn ghost" type="button" disabled={busy} onClick={changed}>Change</button></div>
                : <p class="small">To send, open r0 in your wallet app's browser. Nothing was sent.</p>}
            </>}
          </>}
          {note && <p class="small" role="status">{note}</p>}
          {done && <p class={done.ok ? 'small' : 'error small'} role={done.ok ? 'status' : 'alert'}>{done.text} <a href={`https://basescan.org/tx/${done.hash}`} target="_blank" rel="noopener noreferrer">See it on Basescan</a></p>}
          {done?.ok && S.how !== 'book' && <SaveRecipient address={S.address} suggested={S.name ?? S.knownName ?? ''} onSaved={(b) => setBook(b)} />}
        </div>
      )}
      {err && <p id="send-err" class="error" role="alert">{err}</p>}
      {/* screens2: the choices first, today's explanation below them in small grey */}
      <p class="small muted">Send ETH or USDC on Base from your own wallet. You type or pick the recipient and the amount; r0 checks them, your wallet asks you, and r0 never signs.</p>
      <ul class="small muted plain-list">
        <li>A name is read on chain through r0's relay (Basenames on Base, ENS on Ethereum); names served from a website are not followed. An address that looks like one in your address book but is another is not sent to.</li>
        <li>The relay sees your IP but not the address; the node sees r0's server, not you. The transaction itself goes from your wallet to the network your wallet uses.</li>
      </ul>
    </form>
  );
}

export const usdText = (v: number) => (v < 10 ? v.toFixed(2) : Math.round(v).toLocaleString('en-US'));

/** NIGHT-2v: after a send to a typed address or name arrived, offer to keep it in the address book, so the next send is
 *  picked, not pasted (and look-alikes of it are caught). The book's own rules apply (no look-alike, no second label). */
function SaveRecipient({ address, suggested, onSaved }: { address: string; suggested: string; onSaved: (b: { address: string; label: string }[]) => void }) {
  const [label, setLabel] = useState(suggested); const [msg, setMsg] = useState(''); const [saved, setSaved] = useState(false);
  const tf = useTextField();
  if (saved) return <p class="small" role="status">{msg}</p>;
  return (
    <form class="row send-save" onSubmit={async (e) => {
      e.preventDefault();
      try {
        const b = await import('../lib/addressBook.ts');
        const en = await b.save({ address, label });
        setSaved(true); setMsg(`Saved as "${en.label}" in your address book. Next time, pick it from there.`); onSaved(await b.known());
      } catch (x: any) { setMsg(x?.message ?? String(x)); }
    }}>
      <label for="send-save-label" class="small">Save this address as</label>
      <input id="send-save-label" {...tf} value={label} maxLength={60} onInput={(e) => setLabel((e.target as HTMLInputElement).value)} />
      <button class="btn ghost" type="submit" disabled={!label.trim()}>Save</button>
      {msg && <p class="error small" role="alert">{msg}</p>}
    </form>
  );
}
