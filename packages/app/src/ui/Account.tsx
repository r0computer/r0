// P4: Account. One place for what identifies you on this device: how the chat history is locked, and the payment
// wallet that buys credits (create one here, or connect a browser wallet). Import and key export are under Advanced.
// Nothing here is sent to r0: the vault lock and wallet key stay on this device; the wallet address reaches the
// Base Sepolia network only when you pay or check a balance.
import { useEffect, useRef, useState } from 'preact/hooks';
import * as vault from '../lib/vault.ts';
import * as wallet from '../lib/wallet.ts';
import type { PayWallet } from '../lib/wallet.ts';
import { copyText } from './md.tsx';
import { walletWords } from '../lib/payWords.ts';
import { watchFunds } from '../lib/fundsWatch.ts';
import { CreateWalletLines } from './WalletLines.tsx';
import { Icon } from './icons.tsx';
import { Rows } from './Rows.tsx';
import { Sheet } from './Sheet.tsx';
import { CODE_FIELD } from '../lib/typing.ts';
import { WalletQr } from './WalletQr.tsx';
import { WALLET_APPS, WALLET_APP_NOTE, showWalletApps } from '../lib/walletApps.ts';
import { useBrowserEth, browserWalletName, browserWallets, pickBrowserWallet, browserEth, currentAccount, onAccountChange } from '../lib/browserWallet.ts';

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const KEEP_DOC = 'https://docs.r0.computer/how-it-works.html#what-r0-s-servers-keep-about-you';

/** P4c: the recovery phrase of a new wallet, shown once, then a check of three of its words. The phrase lives only in
 *  this component's memory and is dropped when the check passes, the user skips, or the screen closes. */
function PhraseBackup({ phrase, onDone, onSkip }: { phrase: string; onDone: () => void; onSkip: () => void }) {
  const words = phrase.split(' ');
  const [pos, setPos] = useState<number[]>();
  const [ans, setAns] = useState<Record<number, string>>({});
  const [bad, setBad] = useState(false);
  if (!pos) return (
    <div class="phrase-box" role="group" aria-labelledby="phrase-h">
      <h4 id="phrase-h">Your recovery phrase</h4>
      <p class="small">Write these {words.length} words on paper, in this order. They are shown only now: r0 does not keep them and cannot recover them. Anyone who has them controls this wallet.</p>
      <ol class="phrase" aria-label="Recovery phrase words">{words.map((x, i) => <li key={i}>{x}</li>)}</ol>
      <div class="account-actions">
        <button class="btn" onClick={() => { setPos(wallet.pickCheckPositions(words.length)); setAns({}); setBad(false); }}>I wrote them down</button>
        <button class="btn ghost" onClick={onSkip}>Skip for now</button>
      </div>
      <p class="small muted">If you skip, the phrase is not shown again. You can still save the wallet's private key later under Advanced.</p>
    </div>
  );
  const ok = pos.every((i) => (ans[i] ?? '').trim());
  return (
    <form class="phrase-box" onSubmit={(e) => { e.preventDefault(); if (wallet.checkWords(phrase, ans)) onDone(); else setBad(true); }}>
      <h4>Check your backup</h4>
      <p class="small">Type the words at these positions from what you wrote down.</p>
      {pos.map((i) => (
        <label class="phrase-check small" key={i}>Word {i}
          <input {...CODE_FIELD} value={ans[i] ?? ''} onInput={(e) => setAns({ ...ans, [i]: (e.target as HTMLInputElement).value })} />
        </label>
      ))}
      {bad && <p class="small warn-text" role="alert">Those words do not match. Check your paper, or go back and look at the phrase again.</p>}
      <div class="account-actions">
        <button class="btn" type="submit" disabled={!ok}>Check</button>
        <button class="btn ghost" type="button" onClick={() => setPos(undefined)}>Show the phrase again</button>
      </div>
    </form>
  );
}

export function lockText(m?: { method: string; address?: string }): { title: string; detail: string } {
  if (!m) return { title: 'No vault on this device', detail: '' };
  if (m.method === 'passkey') return { title: 'Locked with a passkey', detail: 'Your passkey (fingerprint, face or device PIN) unlocks the history. The key is derived on this device each time and never stored.' };
  if (m.method === 'wallet') return { title: 'Locked with a wallet signature', detail: `Your wallet ${m.address ? short(m.address) + ' ' : ''}signs a fixed message to unlock the history; the signature never leaves this device.` };
  return { title: 'Locked with a key kept on this device', detail: 'Protects your history from r0 and anyone who copies the stored data, but not from someone using this unlocked device or browser profile. A passkey is stronger.' };
}

export function Account({ onCredits, main2On = false, onClose }: { onCredits: () => void; main2On?: boolean; onClose: () => void }) {
  // screens2: rows first (the lock of this device, the wallet, Advanced); today's words and buttons one tap deeper
  const [page, setPage] = useState<'' | 'lock' | 'wallet' | 'advanced' | 'have' | 'conly' | 'about' | 'funds'>('');
  useBrowserEth(); // NIGHT-2d: draw again when a wallet turns up late
  const walletName = browserWalletName();
  const several = browserWallets(); // NIGHT-2j: one Connect button per wallet when several announce themselves
  const [meta, setMeta] = useState<Awaited<ReturnType<typeof vault.getMeta>>>();
  const [w, setW] = useState<PayWallet>();
  const [loaded, setLoaded] = useState(false);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [bal, setBal] = useState<string>();
  const [shown, setShown] = useState<string>();
  const [imp, setImp] = useState('');
  const [qr, setQr] = useState(false);
  const [confirmForget, setConfirmForget] = useState(false);
  const [lossOk, setLossOk] = useState(false);
  const [phrase, setPhrase] = useState<string>();
  // NIGHT-2p: after Copy, QR or a faucet link, the balance is read again when the page comes back (and every 15 s, 3 min)
  const [watching, setWatching] = useState(0); const [arrived, setArrived] = useState('');
  const balRef = useRef<string | undefined>(undefined); balRef.current = bal;
  const watch = () => { setArrived(''); setWatching(Date.now()); };
  useEffect(() => {
    if (!watching || !w) return;
    const addr = w.address, before = balRef.current;
    return watchFunds(() => wallet.usdcBalance(addr), before, (v, up) => { if (up) setArrived(`Test USDC arrived: the balance went from ${balRef.current ?? before} to ${v}.`); setBal(v); });
  }, [watching, w?.address]);
  // W4: a verified Basename / ENS name, looked up through the relay only for wallets that existed before (connected or
  // imported); a wallet created here is new and cannot have one, so creating it still sends nothing.
  const [name, setName] = useState<import('../lib/names.ts').Name>();
  useEffect(() => {
    setName(undefined);
    if (!w || !(w.kind === 'browser' || (w.kind === 'local' && w.imported))) return;
    let live = true;
    import('../lib/names.ts').then(async (n) => { const r = await n.lookupNames(n.appReader(), [w.address]); if (live) setName(r[w.address.toLowerCase()]); }).catch(() => {});
    return () => { live = false; };
  }, [w?.address]);
  // NIGHT-2k: the connected browser wallet may since have switched to another account (see browserWallet.ts).
  const [other, setOther] = useState<string>();
  useEffect(() => {
    setOther(undefined);
    if (w?.kind !== 'browser' || w.via === 'base') return;
    const eth = browserEth(), mine = w.address.toLowerCase();
    if (!eth) return;
    let live = true;
    const see = (a: string | undefined) => { if (live) setOther(a && a.toLowerCase() !== mine ? a : undefined); };
    currentAccount(eth).then(see);
    const off = onAccountChange(eth, see);
    return () => { live = false; off(); };
  }, [w?.address, w?.kind, w?.kind === 'browser' ? w.via : undefined]);
  const browserWallet = vault.hasWallet();
  const inCb = wallet.inCoinbaseWallet();
  const [pkOk, setPkOk] = useState(false);
  const [pkAny, setPkAny] = useState(false);
  useEffect(() => { (globalThis as any).PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.().then((x: boolean) => setPkAny(!!x), () => {}); }, []);
  const [pkMsg, setPkMsg] = useState('');
  useEffect(() => { vault.passkeySupported().then(setPkOk); }, []);
  // P4b: move this vault to a passkey (all records re-encrypted in one step; nothing changes if it fails).
  const move = async () => {
    setBusy(true); setPkMsg('');
    try { await vault.moveToPasskey(setPkMsg); setMeta(await vault.getMeta()); setPkMsg('Done: your history is now locked with the passkey.'); }
    catch (e: any) { if (e?.name === vault.NO_PRF) setPkOk(false); setPkMsg(e?.name === 'NotAllowedError' ? 'The passkey prompt was closed or timed out. Your history is unchanged.' : `${e?.message ?? String(e)}${/Nothing was( set up or)? changed/.test(e?.message) ? '' : ' Your history is unchanged.'}`); }
    finally { setBusy(false); }
  };

  useEffect(() => { vault.getMeta().then(setMeta); wallet.getWallet().then((x) => { setW(x); setLoaded(true); }); }, []);
  // A shown key is hidden again after a minute.
  useEffect(() => { if (!shown) return; const t = setTimeout(() => setShown(undefined), 60_000); return () => clearTimeout(t); }, [shown]);

  const act = async (f: () => Promise<PayWallet | void>, done?: string) => {
    setBusy(true); setMsg('');
    try { const r = await f(); if (r) { setW(r); setBal(undefined); setPage((x) => (x === 'have' || x === 'conly' ? 'wallet' : x)); } if (done) setMsg(done); } catch (e: any) { setMsg(e?.message ?? String(e)); } finally { setBusy(false); }
  };
  const doImport = () => act(async () => { const r = await wallet.importWallet(imp); setImp(''); return r; }, 'Wallet imported into this device\'s encrypted vault.');
  const lock = lockText(meta);

  const LOCK_VALUE: Record<string, string> = { device: 'Device key', passkey: 'Passkey', wallet: 'Wallet signature' };
  // the shown private key: on Advanced, and on the Wallet page where Remove offers "Show its private key first"
  const keyBox = shown ? <div class="key-box"><code class="mono">{shown}</code><button class="link" onClick={async () => { if (await copyText(shown)) setMsg('Key copied. It is cleared from the clipboard if that setting is on.'); }}>Copy</button> <button class="link" onClick={() => setShown(undefined)}>Hide</button></div> : null;
  const TITLE = { lock: 'Lock', wallet: 'Wallet', advanced: 'Advanced', have: 'I already have a wallet', conly: 'For credits only', about: 'About this wallet', funds: 'Add funds' } as const;
  const UP: Record<string, typeof page> = { have: 'wallet', conly: 'wallet', about: 'wallet', funds: 'wallet' };
  return (
    <Sheet title={page ? TITLE[page] : 'Account'} onClose={onClose} onBack={page ? () => setPage(UP[page] ?? '') : undefined}>
    <div class={`account${page ? ' spage spage-' + page : ''}`}>
      {!page && <>
      <p class="keep-line"><b>What r0's servers keep about you: nothing.</b> <span class="small muted">No account, no chats, nothing that links a request to you.</span>{' '}
        <a class="small" href={KEEP_DOC} target="_blank" rel="noopener noreferrer">The details</a></p>
      <h3 class="sgroup">This device</h3>
      <Rows open={(id) => setPage(id as 'lock')} rows={[{ id: 'lock', name: 'Lock', value: meta ? LOCK_VALUE[meta.method] ?? meta.method : undefined }]} />
      <h3 class="sgroup">Wallet</h3>
      <Rows open={(id) => setPage(id as 'wallet' | 'advanced')} rows={[{ id: 'wallet', name: 'Wallet', value: !loaded ? undefined : w ? short(w.address) : 'None' }, { id: 'advanced', name: 'Advanced' }]} />
      </>}
      {page === 'lock' && <>
      <p><b>{lock.title}</b></p>
      <p class="small muted">{lock.detail}</p>
      {meta?.createdAt && <p class="small muted">Vault created {meta.createdAt.slice(0, 10)}. Chats, credits, receipts and the payment wallet are stored here, encrypted with AES-256-GCM.</p>}
      {meta && meta.method !== 'passkey' && (pkOk
        ? <div class="account-actions"><button class="btn ghost" disabled={busy} onClick={move}>Lock with a passkey instead</button>
            <span class="small muted">Your history is encrypted again with a new passkey on this device. Other r0 tabs close; after this, the passkey unlocks r0 here.</span></div>
        : <p class="small muted">This browser offers no passkey with the needed extension (PRF), so the lock cannot be moved to one here.</p>)}
      {pkMsg && <p class="small" role="status">{pkMsg}</p>}

      </>}
      {page === 'wallet' && <>
      {!loaded ? <p class="small muted">Loading…</p> : !w ? (inCb ? <>
        <div class="account-actions">
          {!inCb && several.length >= 2
            ? several.map((x) => <button key={x.id} class="btn ghost" disabled={busy} onClick={() => { pickBrowserWallet(x.id); act(wallet.connectWallet, `${x.name} connected.`); }}>{`Connect ${x.name}`}</button>)
            : <button class={inCb ? 'btn' : 'btn ghost'} disabled={busy || !browserWallet} onClick={() => act(wallet.connectWallet, 'Browser wallet connected.')}>{inCb ? 'Connect Coinbase Wallet' : walletName ? `Connect ${walletName}` : 'Connect browser wallet'}</button>}
          {!inCb && <button class="btn ghost" disabled={busy} onClick={() => act(wallet.connectBase, 'Coinbase Wallet connected.')}>Connect Coinbase Wallet</button>}
          {!browserWallet && <p class="small muted">No browser wallet found on this device. Creating one above needs no app or extension.</p>}
          {!browserWallet && showWalletApps() && <p class="small">{WALLET_APPS.map((w) => <a class="link" href={w.href} rel="noopener noreferrer">{`Open in the ${w.name} app`}</a>)} <span class="muted">{WALLET_APP_NOTE}</span></p>}
        </div>
      </> : <>
        {/* W-wallet-create: the default is a Base Account made with a passkey in Coinbase Wallet's window (opened by this
            tap); it pays for credits and signs trades. Connecting a wallet comes second; device-only wallets last. */}
        <div class="account-actions">
          {!inCb && <button class="btn" disabled={busy} onClick={() => act(wallet.connectBase, 'Wallet ready. It pays for credits and signs trades; you confirm each one in Coinbase Wallet with your passkey.')}>Create wallet</button>}
          {!inCb && <CreateWalletLines />}
        </div>
        {/* screens2: the one white button first, the other ways one tap deeper, today's words below them */}
        <h3 class="sgroup">Other ways</h3>
        <Rows open={(id) => setPage(id as 'have')} rows={[{ id: 'have', name: 'I already have a wallet' }, { id: 'conly', name: 'For credits only', value: 'Do not sign trades' }]} />
      </>      ) : (
        <div class="wallet-card">
          <div class="row"><span class="mono">{w.address}</span><span class="addr-actions"><button class="link" onClick={async () => { if (await copyText(w.address)) { setMsg('Address copied. r0 checks the test USDC balance again when you come back.'); watch(); } }} aria-label="Copy wallet address"><Icon name="copy" size={13} />Copy</button><button class="link" aria-expanded={qr} aria-controls="wallet-qr" onClick={() => { if (!qr) watch(); setQr(!qr); }}><Icon name="qr" size={13} />{qr ? 'Hide QR' : 'QR'}</button></span></div>
          {qr && <WalletQr id="wallet-qr" address={w.address} />}
          {other && <p class="small warn-text" role="status">Your wallet now uses {short(other)}, not this address, so payments stop until they match.{' '}
            <button class="link" disabled={busy} onClick={() => act(wallet.connectWallet, `Now using ${short(other)}.`)}>{`Use ${short(other)}`}</button></p>}
          {name && <p class="small wallet-name"><b>{name.name}</b> <span class="muted">· {name.label}, checked both ways (the name points back to this address)</span></p>}
          {w.kind === 'local' && phrase && <PhraseBackup phrase={phrase}
            onDone={async () => { await wallet.markExported('phrase'); setPhrase(undefined); setW(await wallet.getWallet()); setMsg('Backup checked. Keep the paper somewhere safe: those words restore this wallet under Advanced > Import.'); }}
            onSkip={() => { setPhrase(undefined); setMsg(''); }} />}
          {w.kind === 'local' && !w.exportedAt && !w.imported && !phrase && <p class="small warn-text">Not backed up: if this device's vault is erased, this wallet and any test USDC in it are gone. Save the key under Advanced.</p>}
          {w.kind === 'local' && w.backup === 'phrase' && <p class="small muted">Backed up with its recovery phrase.</p>}
          <div class="account-actions">
            <button class="btn ghost" disabled={busy} onClick={() => act(async () => setBal(await wallet.usdcBalance(w.address)))}>Check test USDC balance</button>
            <button class="btn" onClick={onCredits}>Buy credits</button>
          </div>
          {/* screens2: what this wallet is and how to add funds stand one tap deeper, in today's words */}
          <Rows open={(id) => setPage(id as 'about')} rows={[...(w.kind === 'browser' && w.via === 'base' ? [{ id: 'funds', name: 'Add funds', value: 'Test network' }] : []), { id: 'about', name: 'About this wallet' }]} />
          {arrived && <p class="small" role="status"><b>{arrived}</b></p>}
          {bal !== undefined && <p class="small">Balance: <b>{bal} test USDC</b>. <span class="muted">Read through r0's relay: the public node sees r0's server, not your IP; the relay sees your IP, not the address.</span></p>}
          {w.kind === 'local' && keyBox}
          {!confirmForget
            ? <button class="link danger" onClick={() => { setConfirmForget(true); if (w.kind === 'local' && !w.exportedAt && !w.imported && bal === undefined) wallet.usdcBalance(w.address).then(setBal).catch(() => {}); }}>{w.kind === 'browser' ? 'Disconnect' : w.kind === 'smart' ? 'Remove passkey account from this device' : 'Remove wallet from this device'}</button>
            : <div class="small">{w.kind === 'local' && !w.exportedAt && !w.imported ? <>
                {/* NIGHT-2w: a wallet never backed up went with one more tap; now its balance is read and said, the key can be
                    saved first, and Remove waits for a tick that says what is lost */}
                <p>This wallet was never backed up{bal !== undefined && Number(bal) > 0 ? <> and holds <b>{bal} test USDC</b></> : ''}. Removing it loses it and anything in it for good: nobody, r0 included, can bring it back.</p>
                <p><button class="btn ghost" onClick={async () => { setShown(w.key); setW({ ...w, exportedAt: new Date().toISOString(), backup: w.backup ?? 'key' }); await wallet.markExported('key'); setConfirmForget(false); setMsg('Save the private key shown above before removing the wallet.'); }}>Show its private key first</button></p>
                <label class="check"><input type="checkbox" checked={lossOk} onChange={(e) => setLossOk((e.target as HTMLInputElement).checked)} /> I understand that this wallet{bal !== undefined && Number(bal) > 0 ? ` and its ${bal} test USDC` : ''} will be lost</label>
              </> : null}
                <p><button class="btn danger" disabled={w.kind === 'local' && !w.exportedAt && !w.imported && !lossOk} onClick={() => act(async () => { await wallet.forgetWallet(); setW(undefined); setShown(undefined); setConfirmForget(false); setLossOk(false); }, 'Removed.')}>Remove</button>{' '}
                <button class="btn ghost" onClick={() => { setConfirmForget(false); setLossOk(false); }}>Cancel</button></p></div>}
        </div>
      )}
      <p class="small muted">{walletWords(main2On)} Credits are blind-signed: r0 sees which wallet paid for a pack, but cannot link this wallet to your chats, to the credits you spend or to your receipts.</p>
      </>}
      {page === 'have' && <>
        <div class="account-actions">
          {!inCb && several.length >= 2
            ? several.map((x) => <button key={x.id} class="btn ghost" disabled={busy} onClick={() => { pickBrowserWallet(x.id); act(wallet.connectWallet, `${x.name} connected.`); }}>{`Connect ${x.name}`}</button>)
            : <button class={inCb ? 'btn' : 'btn ghost'} disabled={busy || !browserWallet} onClick={() => act(wallet.connectWallet, 'Browser wallet connected.')}>{inCb ? 'Connect Coinbase Wallet' : walletName ? `Connect ${walletName}` : 'Connect browser wallet'}</button>}
          {!inCb && <button class="btn ghost" disabled={busy} onClick={() => act(wallet.connectBase, 'Coinbase Wallet connected.')}>Connect Coinbase Wallet</button>}
          {!browserWallet && <p class="small muted">No browser wallet found on this device. Creating one above needs no app or extension.</p>}
          {!browserWallet && showWalletApps() && <p class="small">{WALLET_APPS.map((w) => <a class="link" href={w.href} rel="noopener noreferrer">{`Open in the ${w.name} app`}</a>)} <span class="muted">{WALLET_APP_NOTE}</span></p>}
        </div>
      </>}
      {page === 'conly' && <>
        <p class="small muted">These do not sign trades.</p>
        <div class="account-actions">
          <button class="btn ghost" disabled={busy} onClick={() => act(async () => { const r = await wallet.createWallet(); setPhrase(r.phrase); return r.wallet; }, 'Wallet created. Its key is kept only in this device\'s encrypted vault.')}>Create a wallet on this device</button>
          {pkAny && <button class="btn ghost" disabled={busy} onClick={() => act(wallet.createPasskeyAccount, 'Passkey account created. Add test USDC to it to pay for credits; your passkey confirms each payment.')}>Create with a passkey</button>}
          <p class="small muted">On this device: a key kept in the encrypted vault, with a 12-word recovery phrase to write down.{pkAny ? ' With a passkey: a smart account on Base Sepolia owned by a passkey for r0 on this device, with nothing to write down; finding its address asks the public Base Sepolia network once.' : ''}</p>
        </div>
      </>}
      {page === 'about' && <>
      {w && <div class="wallet-card">
          <p class="small muted">{w.kind === 'browser'
            ? w.via === 'base' ? 'Your Coinbase Wallet account (Base Account). r0 keeps only its address; you confirm each payment in the Coinbase Wallet window. It needs test USDC on Base Sepolia, no ETH.'
            : 'A browser wallet you connected. r0 keeps only its address; your wallet signs each payment.'
            : w.kind === 'smart'
            ? `A smart account on Base Sepolia, created ${w.createdAt.slice(0, 10)}, owned by a passkey on this device. The passkey is its key: it stays in your device's authenticator (and in your passkey sync, if you use one). The contract is deployed with its first transaction.`
            : `${w.imported ? 'Imported' : 'Created'} on this device ${w.createdAt.slice(0, 10)}. Its private key is kept only in this device's encrypted vault, locked like your chats. It is not in backups or sync.`}</p>
                    {w.kind === 'smart' && <p class="small muted">Your passkey confirms each payment. The account needs test USDC only, no ETH: r0 sets it up on Base Sepolia with your first payment.</p>}
      </div>}
      </>}
      {page === 'funds' && <>
          {w && w.kind === 'browser' && w.via === 'base' && <div class="add-funds"><p class="mono small">{w.address}</p>
            <p class="small"><b>Add funds</b> (test network): send test USDC to this address from <a href="https://faucet.circle.com/" target="_blank" rel="noopener noreferrer" onClick={watch}>Circle's test faucet</a> (pick Base Sepolia), and a little test ETH for the network fee from a <a href="https://docs.base.org/base-chain/tools/network-faucets" target="_blank" rel="noopener noreferrer">Base Sepolia faucet</a>. Test money has no value. Adding real funds stays off until trading on Base mainnet is switched on.</p>
            <CreateWalletLines />
          </div>}
      </>}
      {page === 'advanced' && <>
        {w?.kind === 'local' && (<>
          <h4>Back up the wallet key</h4>
          <p class="small muted">Anyone with this key controls the wallet. Store it somewhere only you can read. It is shown for one minute.</p>
          {!shown
            ? <button class="btn ghost" onClick={async () => { setShown(w.key); setW({ ...w, exportedAt: new Date().toISOString(), backup: w.backup ?? 'key' }); await wallet.markExported('key'); }}>Show private key</button>
            : keyBox}
        </>)}
        <h4>Import a wallet</h4>
        <p class="small muted">For test money only. Never paste a key or phrase that holds real funds: a wallet imported here pays with Base Sepolia test USDC. {w ? 'This replaces the current payment wallet on this device.' : ''} A recovery phrase uses its first account (m/44'/60'/0'/0/0), like the wallets created here.</p>
        <label class="small" for="import-key">Private key (64 hex characters) or recovery phrase (12 to 24 words)</label>
        <input id="import-key" class="mono" type="password" {...CODE_FIELD} enterkeyhint="go" value={imp} onInput={(e) => setImp((e.target as HTMLInputElement).value)} onKeyDown={(e) => { if (e.key === 'Enter' && !busy && imp.trim()) { e.preventDefault(); doImport(); } }} />
        <button class="btn ghost" disabled={busy || !imp.trim()} onClick={doImport}>Import</button>
      </>}
      {msg && <p class="small" role="status">{msg}</p>}

    </div>
    </Sheet>
  );
}
