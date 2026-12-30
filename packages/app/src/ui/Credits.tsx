// APP-look (app-look/screens2, Credits.html): Credits, loaded when it opens (first-load budget).
import { testBuyWords } from '../lib/payWords.ts';
import { useEffect, useState } from 'preact/hooks';
import {  type Config} from '../lib/api.ts';
import {  CODE_FIELD } from '../lib/typing.ts';
import * as credits from '../lib/credits.ts';
import { getWallet, mainnetPayRefusal, type PayWallet } from '../lib/wallet.ts';
import { Usage } from './Usage.tsx';
import { Sheet } from './Sheet.tsx';
import { Rows } from './Rows.tsx';
import { shortName } from '../lib/shortName.ts';
import { spentToday, type UsageEntry } from '../lib/usage.ts';
import {  span } from '../lib/usage.ts';
import {  shieldedModels} from '../lib/shieldTurn.ts';
import { untilUtcMidnight } from '../lib/utcReset.ts';

type Pack = Config['packs'][number];
const nextLocal = () => { const n = new Date(); return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1)); };
const amount = (n: number) => n.toLocaleString('en-US');

/** APP-look (app-look/screens2, Credits.html): what is left for Verified models, about how many messages that is with
 *  the model in use, the free button, the three amounts (each opens today's payment, with the amount, where bought
 *  credits live and the limits, before anything is paid) and rows for the rest of today's Credits: a code, Shielded
 *  credits, activity, why a payment can't be linked to a chat, and test money. */
export function Credits({ cfg, bal, onChange, modelName, onAccount, onClose, model, names }: { cfg: Config; bal: number; onChange: () => void; modelName: (id?: string) => string; onAccount: () => void; onClose: () => void; /** the Verified model in use */ model?: Config['models'][number]; /** every model name listed, for short names */ names: string[] }) {
  const [msg, setMsg] = useState(''); const [busy, setBusy] = useState(false);
  const [page, setPage] = useState('');
  const [payW, setPayW] = useState<PayWallet | null>();
  useEffect(() => { getWallet().then((x) => setPayW(x ?? null)); }, [busy]);
  // NIGHT-1h: the free claim's answer sits under its own button (it was printed under the packs, off-screen on a phone)
  const [freeMsg, setFreeMsg] = useState(''); const [refused, setRefused] = useState<'' | 'address' | 'all'>(credits.freeRefusedKind());
  const [list, setList] = useState<UsageEntry[]>();
  useEffect(() => { credits.usage().then(setList).catch(() => setList([])); }, [bal]);
  // A code claim whose answer was lost resumes when Credits opens (the code page is one tap deeper since APP-look; the
  // claim used to resume when the sheet opened, so it still does, once, here)
  const [codeMsg, setCodeMsg] = useState('');
  useEffect(() => { credits.resumeCode(cfg).then((n) => { if (n) { setCodeMsg(`Added ${n} credits from your code.`); onChange(); } }).catch(() => {}); }, []);
  const day = new Date().toISOString().slice(0, 10);
  const claimed = !!list?.some((e) => e.kind === 'free' && e.at.slice(0, 10) === day);
  const [shN, setShN] = useState<number>();
  const shOn = shieldedModels(cfg).length > 0 && !!cfg.shielded?.creditKey;
  useEffect(() => { if (shOn) credits.shielded.balance(cfg).then(setShN).catch(() => {}); }, [busy, page]);
  const free = async () => {
    setBusy(true); setFreeMsg('');
    try { const n = await credits.claimFree(cfg, cfg.freeCreditsPerDay); credits.setFreeRefused(false); setRefused(''); setFreeMsg(`Added ${n} free credits.`); onChange(); }
    catch (e: any) { if (e?.status === 429) { const k = credits.refusalKind(e); credits.setFreeRefused(k === 'all' ? 'all' : true); setRefused(k); } setFreeMsg(e.message); } finally { setBusy(false); }
  };
  // REVIEW-A: with real sales open, the real purchase comes first and the test one sits under it, titled Test
  const main2On = !!cfg.main2?.key, testWords = testBuyWords(main2On);
  const buy = async (id: string) => { setBusy(true); setMsg(''); try { const r = await credits.buy(cfg, id, setMsg); setMsg(`Added ${r.credits} credits.${r.tx ? ' Tx ' + r.tx.slice(0, 12) + '…' : ''}`); onChange(); } catch (e: any) { setMsg(e.message); } finally { setBusy(false); } };
  const taken = !!refused || claimed;
  const per = model?.credits ?? 0;
  const tiles: { id: string; credits: number; price: string; net: 'base' | 'test' }[] = main2On
    ? cfg.main2!.packs.map((p) => ({ id: p.id, credits: p.credits, price: p.price, net: 'base' as const }))
    : cfg.packs.map((p) => ({ id: p.id, credits: p.credits, price: p.price, net: 'test' as const }));
  const payFrom = payW !== undefined && <p class="small">{payW
    ? <>Pays from <span class="mono">{payW.address.slice(0, 6)}…{payW.address.slice(-4)}</span> ({payW.kind === 'browser' ? (payW.via === 'base' ? 'Coinbase Wallet' : 'browser wallet') : payW.kind === 'smart' ? 'passkey account' : 'wallet on this device'}). <button class="link" onClick={onAccount}>Change in Account</button></>
    : <>No payment wallet yet. <button class="link" onClick={onAccount}>Create or connect one in Account</button></>}</p>;
  const testPacks = (packs: Pack[]) => <div class="packs">{packs.map((p) => <button key={p.id} class="btn ghost" disabled={busy} onClick={() => buy(p.id)}>{p.credits} credits · {p.price.replace(/^\$/, '')} test USDC</button>)}</div>;
  const PAGES: Record<string, [string, () => any]> = {
    free: ['Free credits', () => <>
      <p class="small">{cfg.freeCreditsPerDay} free credits per day per network address, new ones from 00:00 UTC ({untilUtcMidnight()}). Phone networks, offices and VPNs often share one address, so its credits may already be taken.</p>
    </>],
    code: ['I have a code', () => <CodeCredits cfg={cfg} busy={busy} setBusy={setBusy} onChange={onChange} resumed={codeMsg} />],
    shield: ['Credits for Shielded models', () => <ShieldCredits cfg={cfg} busy={busy} setBusy={setBusy} />],
    activity: ['Activity', () => <>
      <Usage bal={bal} modelName={modelName} />
      <p class="small muted">1 credit = ${cfg.creditUsd.toFixed(3)}. Models cost {span(cfg.models.map((m) => m.credits))} per message. Long chats, documents and images cost more: {span(cfg.models.map((m) => m.creditsPer64k ?? 1))} for each further 64 KB, depending on the model.</p>
    </>],
    why: ['Why a payment can\u2019t be linked to a chat', () => <>
      <h3 class="sr-only">Why your payments can't be linked to your chats</h3>
      <p class="small">Credits are blind-signed tokens (Privacy Pass). Your device hides each token before r0 signs it, so the token you later spend looks nothing like anything r0 saw when you paid. Chats are sent through a relay, so the gateway that redeems tokens gets them without your IP address. Today r0 runs the relay too.</p>
    </>],
    test: ['Try it with test money', () => <>
      <h3 class="sr-only">{testWords.title}</h3>
      <p class="small muted">{testWords.note}</p>
      {payFrom}
      {testPacks(cfg.packs)}
      {msg && <p class="small" role="status">{msg}</p>}
    </>],
  };
  for (const t of tiles) PAGES['buy-' + t.id] = [`${amount(t.credits)} credits`, () => t.net === 'base'
    ? <MainCredits cfg={cfg} payW={payW} busy={busy} setBusy={setBusy} onChange={onChange} onAccount={onAccount} only={t.id} />
    : <>
      <h3 class="sr-only">{testWords.title}</h3>
      <p class="small muted">{testWords.note}</p>
      {payFrom}
      {testPacks(cfg.packs.filter((p) => p.id === t.id))}
      {msg && <p class="small" role="status">{msg}</p>}
    </>];
  const cur = PAGES[page];
  const spent = list ? spentToday(list) : undefined;
  return (
    <Sheet title={cur ? cur[0] : 'Credits'} size="mid" onClose={onClose} onBack={cur ? () => setPage('') : undefined}>
      {cur ? <div class={`spage spage-${page.replace(/^buy-.*/, 'buy')}`}>{cur[1]()}</div> : <div class="credits2">
        <p class="cr-big"><span class="cr-n">{amount(bal)}</span> <span class="cr-l">left</span></p>
        {per > 0 && model && <p class="cr-about">About {amount(Math.floor(bal / per))} message{Math.floor(bal / per) === 1 ? '' : 's'} with {shortName(model.name, names)}</p>}
        <button class={`btn block cr-free${taken ? ' ghost' : ''}`} disabled={busy} onClick={free} aria-label={taken ? 'Taken today. Ask again' : undefined}>{taken ? 'Taken today' : 'Get today\u2019s free credits'}</button>
        <button class="link cr-sub" onClick={() => setPage('free')}>{taken ? `New ones at ${nextLocal()}` : `${cfg.freeCreditsPerDay} free every day, new ones at ${nextLocal()}`}</button>
        {refused && !freeMsg && <p class="small callout">{refused === 'all' ? "Today's free credits for everyone are used up." : "Today's free credits for your network address were already taken."} A code or test credits below work today.</p>}
        {freeMsg && <p class="small" role="status">{freeMsg}</p>}
        <h3 class="sgroup">{main2On ? 'Buy with USDC on Base' : testWords.title}</h3>
        <div class="cr-tiles">{tiles.map((t) => <button key={t.id} class="cr-tile" disabled={busy} onClick={() => setPage('buy-' + t.id)} aria-label={`${amount(t.credits)} credits for ${t.price.replace(/^\$/, '$')}${t.net === 'test' ? ' in test USDC' : ''}`}><b>{amount(t.credits)}</b><span>{t.price.startsWith('$') ? t.price : '$' + t.price}</span></button>)}</div>
        {msg && !page && <p class="small" role="status">{msg}</p>}
        {codeMsg && !page && <p class="small" role="status">{codeMsg}</p>}
        <div class="cr-rows">
          <Rows open={setPage} rows={[
            { id: 'code', name: 'I have a code' },
            ...(shOn ? [{ id: 'shield', name: 'Credits for Shielded models', value: shN === undefined ? undefined : amount(shN) }] : []),
            { id: 'activity', name: 'Activity', value: spent === undefined ? undefined : `${spent} today` },
            { id: 'why', name: 'Why a payment can\u2019t be linked to a chat' },
            ...(main2On ? [{ id: 'test', name: 'Try it with test money' }] : []),
          ]} />
        </div>
      </div>}
    </Sheet>
  );
}

/** U-codes: a credit code from r0 becomes ordinary blind credits; r0 cannot tell which credits came from which code. */
function CodeCredits({ cfg, busy, setBusy, onChange, resumed }: { cfg: Config; busy: boolean; setBusy: (b: boolean) => void; onChange: () => void; /** the sentence of a claim resumed when Credits opened */ resumed?: string }) {
  const [code, setCode] = useState(''); const [msg, setMsg] = useState(resumed ?? '');
  const go = async () => {
    setBusy(true); setMsg('');
    try { const n = await credits.redeemCode(cfg, code.trim(), (i) => setMsg(`Preparing credits… ${i}`)); setCode(''); setMsg(`Added ${n} credits from your code.`); onChange(); } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  };
  return (
    <section class="code-credits" aria-label="Credits from a code">
      <h3>Have a code?</h3>
      <p class="small muted">A code from r0 gives ordinary blind credits, the same as bought ones. Your device hides them before r0 signs them, so r0 cannot link them to the code.</p>
      <div class="code-row"><input id="credit-code" class="mono" {...CODE_FIELD} enterkeyhint="go" placeholder="r0c-…" aria-label="Credit code" value={code} onInput={(e) => setCode((e.target as HTMLInputElement).value)} onKeyDown={(e) => { if (e.key === 'Enter' && !busy && code.trim()) { e.preventDefault(); void go(); } }} />
        <button class="btn ghost" disabled={busy || !code.trim()} onClick={go}>Use code</button></div>
      {msg && <p class="small" role="status">{msg}</p>}
    </section>
  );
}

// NIGHT-1aj: bought credits exist only in this browser's vault (blind tokens: r0 cannot restore them, it cannot tell
// whose they are). Nothing said so, and a private window deletes them when it closes.
export const STORED_HERE = "Bought credits are kept only in this browser's storage on this device, like your chats: r0 cannot see whose they are, so it cannot restore them. Clearing the browser, or closing a private window, deletes them.";

export const KEEP_BOUGHT = 'Keep a copy: Settings, Back up, restore, import, with your credits included.';

/** MAIN2-c (shown only while the gateway's config carries main2): credits bought with real USDC on Base, from a browser
 *  wallet only. They spend on the same Verified models, after free and test credits (credits.pickPurse). */
function MainCredits({ cfg, payW, busy, setBusy, onChange, onAccount, only }: { cfg: Config; payW: PayWallet | null | undefined; busy: boolean; setBusy: (b: boolean) => void; onChange: () => void; onAccount: () => void; /** APP-look: the one amount chosen on the first level */ only?: string }) {
  const [n, setN] = useState<number>(); const [msg, setMsg] = useState('');
  useEffect(() => { credits.mainnet.balance(cfg).then(setN).catch(() => {}); }, [busy]);
  const refusal = payW === undefined ? undefined : mainnetPayRefusal(payW ?? undefined);
  const buy = async (id: string) => { setBusy(true); setMsg(''); try { const r = await credits.mainnet.buy(cfg, id, setMsg); setMsg(`Added ${r.credits} credits paid with USDC on Base.${r.tx ? ' Tx ' + r.tx.slice(0, 12) + '…' : ''} ${KEEP_BOUGHT}`); onChange(); } catch (e: any) { setMsg(e.message); } finally { setBusy(false); } };
  const lim = cfg.main2!.limits;
  return (
    <section class="main-credits" aria-label="Buy with real USDC on Base">
      <h3>Buy with real USDC on Base</h3>
      <p class="small">Real money: USDC on Base mainnet, paid from your own browser wallet (you approve each payment in the wallet). {n !== undefined && <>You have <b>{n}</b> credits bought this way.</>}</p>
      <p class="small muted">{STORED_HERE}</p>
      <p class="small muted">Which balance a message spends: free, code and test credits first; these only when the others do not cover the message. Limits: {lim.purchaseUsdMax ? `${lim.purchaseUsdMax} USD per purchase, ` : ''}{lim.walletUsdPerDay} USD per wallet per day.</p>
      {refusal && <p class="small" role="note">{refusal.replace(' Nothing was paid.', '')} <button class="link" onClick={onAccount}>Open Account</button></p>}
      <div class="packs">{cfg.main2!.packs.filter((p) => !only || p.id === only).map((p) => <button key={p.id} class="btn ghost" disabled={busy || !!refusal} onClick={() => buy(p.id)}>{p.credits} credits · {p.price.replace(/^\$/, '')} USDC</button>)}</div>
      {msg && <p class="small" role="status">{msg}</p>}
    </section>
  );
}

/** S1f: bought Shielded credits, kept apart from Verified credits. Shielded takes only these, so it has no free tier. */
function ShieldCredits({ cfg, busy, setBusy }: { cfg: Config; busy: boolean; setBusy: (b: boolean) => void }) {
  const [n, setN] = useState<number>(); const [msg, setMsg] = useState('');
  useEffect(() => { credits.shielded.balance(cfg).then(setN).catch(() => {}); }, [busy]);
  const buy = async (id: string) => { setBusy(true); setMsg(''); try { const r = await credits.shielded.buy(cfg, id, setMsg); setMsg(`Added ${r.credits} Shielded credits.${r.tx ? ' Tx ' + r.tx.slice(0, 12) + '…' : ''} ${KEEP_BOUGHT}`); } catch (e: any) { setMsg(e.message); } finally { setBusy(false); } };
  return (
    <section class="shield-credits" aria-label="Shielded credits">
      <h3>Shielded credits</h3>
      <p class="small">Shielded models take only Shielded credits, and these are only bought: there is no free tier. Verified credits are not used there. {n !== undefined && <>You have <b>{n}</b>.</>}</p>
      <p class="small muted">{STORED_HERE}</p>
      <div class="packs">{cfg.packs.map((p) => <button key={p.id} class="btn ghost" disabled={busy} onClick={() => buy(p.id)}>{p.credits} Shielded credits · {p.price}</button>)}</div>
      {msg && <p class="small">{msg}</p>}
    </section>
  );
}
