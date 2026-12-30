// APP-look (app-look/screens2, Settings.html): Settings, loaded when it opens (first-load budget).
import { enclaveOffered, relayPref, setRelayPref, activeRelay, onRelayDown, onRelayCheck, ENCLAVE_RELAY_LINE, lastRelayCheck, ENCLAVE_RELAY_WORDS, R0_RELAY_WORDS, type RelayKind, type RelayDown } from '../lib/relayChoice.ts';
import type { RelayCheck } from '../../../attest/src/relayWords.ts';
import { RelayCodeLines } from './RelayCodeLines.tsx';
import { padLast30, formatBytes } from '../lib/padUsage.ts';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Fragment} from 'preact';
import {  type Config} from '../lib/api.ts';
import * as vault from '../lib/vault.ts';
import * as chats from '../lib/chats.ts';
import { strictMode, setStrictMode } from '../lib/strict.ts';
import { spellcheckOn, setSpellcheckOn, CODE_FIELD } from '../lib/typing.ts';
import { TEXT_SIZES, setTextSize, textSize } from '../lib/textSize.ts';
import { CONTRASTS, contrast, setContrast } from '../lib/contrast.ts';
import {  autoQuickOn, setAutoQuickOn} from '../lib/quick.ts';
import { paceChoice, saveDataRequested, paceSetting, setPaceSetting, type PaceSetting } from '../lib/pace.ts';
import { cacheSaltOn, setCacheSaltOn } from '../lib/cacheSalt.ts';
import { identityHintOn, setIdentityHintOn } from '../lib/identityHint.ts';
import { pinned, setPinned, waitingBuild, type WaitingBuild } from '../lib/pin.ts';
import * as sync from '../lib/sync.ts';
import { stockMode, setStockMode, type StockMode } from '../lib/stockAuto.ts';
import {  PanicButton } from './AccountMenu.tsx';
import { ImportChats } from './ImportChats.tsx';
import { copyChat } from './md.tsx';
import { COPY_NOTE } from '../lib/clipboard.ts';
import { clipClearOn, setClipClearOn} from '../lib/clipboard.ts';
import {  display} from '../lib/shortcuts.ts';
import {  TradeLimit} from './Swap.tsx';
import {  keptState, askToKeep, deletesUnused, HOW_HOME, type Kept } from '../lib/keepStorage.ts';
import {  VoiceSettings} from './Voice.tsx';
import {  guardEnabled, setGuardEnabled} from '../lib/promptGuard.ts';
import { LOCK_CHOICES, lockAfter, lockLabel, setLockAfter} from '../lib/autoLock.ts';
import { Select } from './Select.tsx';
import { ShieldHide, ShieldInvite, PreviewSetting } from './ShieldPanel.tsx';
import {  shieldedModels} from '../lib/shieldTurn.ts';
import { saveFile} from '../lib/download.ts';
import {  noticeOn, noticeSupported, setNotice } from '../lib/doneNotice.ts';
import { installState, installNow, onInstallChange } from '../lib/installApp.ts';
import {  localTime } from '../lib/localTime.ts';
import { WaitingInfo, short, Sheet } from './App.tsx';
import { Rows, type SRow } from './Rows.tsx';
import { alwaysPreview, setAlwaysPreview } from '../lib/shieldTurn.ts';

const download = saveFile;
const PACE_TEXT: Record<PaceSetting, string> = {
  standard: 'Standard (default): padding while the model is quiet, so the relay cannot see single words, pauses or when the model thinks; text is never held back more than 25 ms. The relay can see when the model writes fast (more than 4 KB in 25 ms) and when the answer ends.',
  strict: 'Strict: the same padding, at a fixed rate that changes at most twice per answer part, so the relay also cannot see fast passages or when the answer ended. Text can fall behind on fast models, and the answer closes up to 2 s after its last word.',
  off: 'Off: no padding while the model is quiet. Saves data; the relay can see roughly when words were written and when the model pauses.',
};


type SettingsProps = { cfg: Config; joinSync?: boolean; onLock: () => void; onDeletedAll: () => void; onPanic: () => void; onPersonas: () => void; onMemory: () => void; onConnections: () => void; onChanged: () => void; /** NIGHT-54b: credits left this device; the open chat stays */ onBalance: () => void; onSynced: (r: sync.SyncRound) => void; onClose: () => void };

const LOCK_NAME: Record<string, string> = { passkey: 'Passkey', wallet: 'Wallet', device: 'None' };
const TTL_NAME: Record<string, string> = { null: 'Never', '1h': '1 hour', '1d': '1 day', '1w': '1 week' };
const STOCK_NAME: Record<StockMode, string> = { ask: 'Ask', always: 'Always check', off: 'Never ask' };
const PACE_NAME: Record<PaceSetting, string> = { standard: 'Standard', strict: 'Strict', off: 'Off' };

/** APP-look (app-look/screens2, Settings.html): groups of rows; each row opens its own page in the same sheet with
 *  today's controls and words (nothing removed, where.md lists where each one went). Panic wipe stands alone at the
 *  end, in red, with its two taps. */
export function Settings({ cfg, joinSync, onLock, onDeletedAll, onPanic, onPersonas, onMemory, onConnections, onChanged, onBalance, onSynced, onClose }: SettingsProps) {
  const [armed, setArmed] = useState(false);
  const [m, setM] = useState<string>();
  const [page, setPage] = useState<string>(joinSync ? 'sync' : '');
  const [, setTick] = useState(0); const again = () => setTick((t) => t + 1);
  const [syncOn, setSyncOn] = useState<boolean>();
  useEffect(() => { vault.getMeta().then((x) => setM(x?.method)); }, []);
  useEffect(() => { if (!page) void sync.info().then((x) => setSyncOn(!!x)).catch(() => {}); }, [page]);
  const flip = (set: (v: boolean) => unknown) => async (v: boolean) => { await set(v); again(); };
  const shielded = shieldedModels(cfg).length > 0;
  const quickNames = [...new Set(cfg.models.filter((x) => x.quickAuto).map((x) => x.name))];
  const deleteAll = async () => { if (confirm(`Delete all chats on this device? This cannot be undone.${(await sync.info()) ? ` ${sync.DELETES_TRAVEL} To keep them there, turn sync off first.` : ''}`)) { await chats.removeAll(); onDeletedAll(); onChanged(); } };
  const groups: [string, SRow[]][] = [
    ['History', [
      { id: 'lock', name: 'Lock', value: m ? LOCK_NAME[m] ?? m : undefined, page: () => <>
        <p>History lock: <b>{m === 'wallet' ? 'wallet signature' : m}</b>. Stored on this device, encrypted (AES-256-GCM).</p>
        {m === 'device' ? <p class="small muted">A device key opens by itself. With a passkey (add one in Account) you can lock r0, and it can lock itself.</p>
          : m && <><button class="btn" onClick={onLock}>Lock now</button><AutoLock /></>}
      </> },
      { id: 'sync', name: 'Sync between devices', value: syncOn === undefined ? undefined : syncOn ? 'On' : 'Off', page: () => <SyncSettings cfg={cfg} onSynced={onSynced} startJoin={joinSync} /> },
      { id: 'ttl', name: 'Disappearing chats', value: TTL_NAME[String(chats.defaultTtl())], page: () => <DefaultTimer /> },
      { id: 'backup', name: 'Back up, restore, import', page: () => <>
        <KeepStorage />
        <LazyBackup onChanged={onChanged} onBalance={onBalance} />
        <ImportChats model={cfg?.models[0]?.id ?? ''} onChanged={onChanged} />
        <button class="btn ghost" onClick={async () => download(`r0-chats-${new Date().toISOString().slice(0, 10)}.json`, await chats.exportAll())}>Export a readable copy (JSON, not encrypted; leaves out disappearing chats)</button>
      </> },
      { id: 'delete', name: 'Delete all chats', act: () => void deleteAll() },
    ]],
    ['Before you send', [
      { id: 'guard', name: 'Warn about personal data', sw: { on: guardEnabled(), set: flip(setGuardEnabled) }, page: () => <GuardToggle /> },
      { id: 'strict', name: 'Check before every message', sw: { on: strictMode(), set: flip(setStrictMode) }, page: () => <StrictToggle /> },
      ...(shielded ? [
        { id: 'hide', name: 'Names to always hide', page: () => <ShieldHide preview={false} /> },
        { id: 'preview', name: 'Show what the provider will see', sw: { on: alwaysPreview(), set: flip(setAlwaysPreview) }, page: () => <PreviewSetting /> },
      ] : []),
      { id: 'stock', name: 'Stock tokens', value: STOCK_NAME[stockMode()], page: () => <StockToggle /> },
      ...(enclaveOffered(cfg) ? [{ id: 'relay', name: 'Relay', value: relayPref(cfg) === 'enclave' ? 'Enclave at Phala' : 'r0', page: () => <RelaySetting cfg={cfg} /> }] : []),
      { id: 'salt', name: 'Prompt cache', sw: { on: cacheSaltOn(), set: flip(setCacheSaltOn) }, page: () => <CacheSaltToggle /> },
    ]],
    ['Answers', [
      { id: 'personas', name: 'Personas', page: () => <><p class="small muted">Saved instructions for the model, stored on this device (and synced, encrypted, if sync is on).</p><button class="btn" onClick={onPersonas}>Manage personas</button></> },
      { id: 'memory', name: 'Memory', page: () => <><p class="small muted">Notes you write for models to know, picked on this device for each new chat. Stored only in your encrypted history.</p><button class="btn" onClick={onMemory}>Manage memory</button></> },
      ...(cfg.remoteMcp ? [{ id: 'mcp', name: 'Connected assistants', page: () => <><p class="small muted">Web assistants that use r0 through its remote MCP server. Checks run on r0's server for them.</p><button class="btn" onClick={onConnections}>Manage connected assistants</button></> }] : []),
      noticeSupported() ? { id: 'notice', name: 'Tell me when one is ready', sw: { on: noticeOn(), set: flip(setNotice) }, page: () => <DoneNotice /> }
        : { id: 'notice', name: 'Tell me when one is ready', page: () => <DoneNotice /> },
      { id: 'pace', name: 'Hide their timing', value: PACE_NAME[paceSetting()], page: () => <PaceToggle /> },
      { id: 'quick', name: 'Short thinking', sw: { on: autoQuickOn(), set: flip(setAutoQuickOn) }, page: () => <AutoQuickToggle names={quickNames} /> },
      { id: 'identity', name: 'Model name', sw: { on: identityHintOn(), set: flip(setIdentityHintOn) }, page: () => <IdentityHintToggle /> },
      { id: 'voice', name: 'Voice input', page: () => <VoiceSettings /> },
    ]],
    ['Look and typing', [
      { id: 'text', name: 'Text size', value: TEXT_SIZES.find((x) => x.value === textSize())?.label, page: () => <TextSize /> },
      { id: 'contrast', name: 'Contrast', value: contrast() === 'more' ? 'Stronger' : 'Standard', page: () => <Contrast /> },
      { id: 'spell', name: 'Spell check', sw: { on: spellcheckOn(), set: flip(setSpellcheckOn) }, page: () => <SpellToggle /> },
      { id: 'clip', name: 'Clear the clipboard after a minute', sw: { on: clipClearOn(), set: flip(setClipClearOn) }, page: () => <ClipToggle /> },
    ]],
    ...(shielded ? [['Shielded', [{ id: 'invite', name: 'Invite code', page: () => <ShieldInvite cfg={cfg} /> }]] as [string, SRow[]]] : []),
    ['Trades', [{ id: 'trade', name: 'Limit for one trade', page: () => <TradeLimit /> }]],
    ['This app', [
      ...(installState() !== 'none' ? [{ id: 'install', name: 'Install r0', page: () => <InstallApp /> }] : []),
      { id: 'version', name: 'App version', page: () => <PinSettings cfg={cfg} /> },
    ]],
  ];
  const all = groups.flatMap(([, r]) => r);
  const cur = all.find((r) => r.id === page);
  return (
    <Sheet title={cur ? cur.name : 'Settings'} size="mid" onClose={onClose} onBack={cur ? () => setPage('') : undefined}>
      {cur?.page ? <div class={`spage spage-${cur.id}`}>{cur.page()}</div> : <div class="settings2">
        {groups.map(([g, rows]) => <section key={g} aria-label={g}><h3 class="sgroup">{g}</h3><Rows rows={rows} open={setPage} /></section>)}
        <section class="panic-zone" aria-label="Panic wipe">
          <PanicButton onPanic={onPanic} armed={armed} setArmed={setArmed} big />
          <p class="small muted">Erases everything r0 keeps on this device right away: chats, folders, credits, receipts, the vault key, the offline copy of the app and r0's settings, plus the synced copy on r0's server if sync is on. Unspent credits are lost. Shortcut: {display('Mod+Shift+X')} twice.</p>
          <p class="small muted">r0 keeps no readable copy of your chats. If sync is on, panic wipe also deletes the encrypted synced copy on r0's server (your other devices keep their own chats).</p>
        </section>
      </div>}
    </Sheet>
  );
}

function SyncSettings({ cfg, onSynced, startJoin }: { cfg: Config; onSynced: (r: sync.SyncRound) => void; startJoin?: boolean }) {
  const [s, setS] = useState<sync.SyncInfo | undefined | null>(null);
  const [mode, setMode] = useState<'' | 'join' | 'show'>(startJoin ? 'join' : '');
  // NIGHT-54a: opened from the first-run choice, the code field is brought into view (Sync sits low in Settings)
  const joinRef = useRef<HTMLDivElement>(null);
  const brought = useRef(!startJoin);
  useEffect(() => {
    if (brought.current || s === null || !joinRef.current) return;
    brought.current = true;
    joinRef.current.scrollIntoView({ block: 'center' });
    joinRef.current.querySelector('input')?.focus({ preventScroll: true });
  }, [s, mode]);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);
  const load = async () => setS((await sync.info()) ?? undefined);
  useEffect(() => { load(); }, []);
  const go = async (what: string, f: () => Promise<unknown>) => {
    setBusy(what); setErr('');
    try { await f(); } catch (e: any) { setErr(e.message); } finally { setBusy(''); await load(); }
  };
  const round = () => go('Syncing…', async () => { const r = await sync.run(cfg); if (r) onSynced(r); });
  const join = () => go('Joining…', async () => { await sync.enable(code, cfg); setCode(''); setMode(''); const r = await sync.run(cfg); if (r) onSynced(r); });
  if (s === null) return null;
  const last = s?.last;
  return (
    <div class="sync">
      <h3>Sync between your devices</h3>
      {!s ? <>
        <p class="small muted">Your chats, folders, personas, address book and memory notes, end-to-end encrypted with a sync code that only your devices know. r0 stores ciphertext it cannot read, reached only through the relay. Disappearing chats, incognito chats, credits and wallets kept in r0 never sync; to move credits, make a backup that includes them (below) and restore it on the other device.</p>
        <div class="row">
          <button class="btn ghost" disabled={!!busy} onClick={() => go('Turning on…', async () => { await sync.enable(); setMode('show'); await sync.run(cfg); })}>Turn on sync</button>
          <button class="btn ghost" disabled={!!busy} aria-expanded={mode === 'join'} onClick={() => { setMode(mode === 'join' ? '' : 'join'); setErr(''); }}>I have a code from another device</button>
        </div>
        {mode === 'join' && <div class="backup-form" ref={joinRef}>
          <label class="small" for="sync-code">Sync code from your other device (Settings, Sync, Show sync code)</label>
          <input id="sync-code" class="input mono" {...CODE_FIELD} enterkeyhint="go" value={code} placeholder="r0sync-…" onInput={(e) => { setCode((e.target as HTMLInputElement).value); setErr(''); }} onKeyDown={(e) => { if (e.key === 'Enter' && !busy && code.trim()) { e.preventDefault(); join(); } }} />
          <button class="btn" disabled={!!busy || !code.trim()} onClick={join}>{busy || 'Join and sync'}</button>
        </div>}
      </> : <>
        <p class="small" role="status">Sync is on{s.lastAt ? <>; last sync {localTime(s.lastAt)}{last ? ` (${last.applied} received, ${last.pushed} sent)` : ''}</> : ''}.{s.lastError ? <span class="error"> Last attempt failed: {s.lastError}</span> : ''}</p>
        {last?.tooLarge.length ? <p class="small muted">{last.tooLarge.length} chat{last.tooLarge.length === 1 ? ' is' : 's are'} too large to sync and stay{last.tooLarge.length === 1 ? 's' : ''} on this device only.</p> : null}
        {last?.noRoom?.length ? <p class="small warn-text" role="status">The synced copy is full (25 MB). {last.noRoom.length} chat{last.noRoom.length === 1 ? ' is' : 's are'} not up to date on your other devices. Deleting chats with pictures or documents makes room.</p> : null}
        <div class="row">
          <button class="btn ghost" disabled={!!busy} onClick={round}>{busy === 'Syncing…' ? busy : 'Sync now'}</button>
          <button class="btn ghost" aria-expanded={mode === 'show'} onClick={() => setMode(mode === 'show' ? '' : 'show')}>{mode === 'show' ? 'Hide sync code' : 'Show sync code'}</button>
        </div>
        {mode === 'show' && <div class="backup-form">
          <p class="small">Enter this code on your other device: on r0's first screen there, "I already use r0 on another device", or later in Settings, Sync, I have a code. Capitals and spaces do not matter. Anyone who has it can read your synced chats: keep it like a password, and only type it into r0.</p>
          <p class="mono sync-code" aria-label="Sync code">{s.code.split('-').map((g, i) => <Fragment key={i}>{i ? <wbr /> : null}<span class="nowrap">{(i ? '-' : '') + g}</span></Fragment>)}</p>
          <button class="btn ghost" onClick={async () => { if (await copyChat(s.code)) { setCopied(true); setTimeout(() => setCopied(false), 2000); } }} title={COPY_NOTE}>{copied ? 'Copied' : 'Copy code'}</button>
        </div>}
        <div class="row">
          <button class="btn ghost" disabled={!!busy} onClick={() => go('', async () => { await sync.disable(cfg, false); setMode(''); })}>Turn off on this device</button>
          <button class="btn ghost danger" disabled={!!busy} onClick={() => { if (confirm('Delete the encrypted synced copy on r0\'s server and turn sync off here? Chats on your devices stay.')) go('', async () => { await sync.disable(cfg, true); setMode(''); }); }}>Turn off and delete the synced copy</button>
        </div>
        <p class="small muted">Lost a device? With the sync code you can delete the synced copy from any computer: <code>node r0.mjs sync-delete -</code> (see the <a href="https://docs.r0.computer/cli.html#delete-the-synced-copy-from-another-computer" target="_blank" rel="noopener noreferrer">command line</a>).</p>
      </>}
      {err && <p class="error" role="alert">{err}</p>}
    </div>
  );
}

/** U-autolock */
function AutoLock() {
  const [n, setN] = useState(lockAfter());
  return (
    <div class="default-ttl">
      <p class="small" id="autolock">Lock by itself when not used for:</p>
      <div class="row" role="group" aria-labelledby="autolock">
        {LOCK_CHOICES.map((x) => <button key={x} class={`seg ${n === x ? 'on' : ''}`} aria-pressed={n === x} onClick={() => { setLockAfter(x); setN(x); }}>{lockLabel(x)}</button>)}
      </div>
      <p class="small muted">For this device. An answer being written is finished first. An open incognito chat and files you attached but did not send are gone when r0 locks.</p>
    </div>
  );
}

function DefaultTimer() {
  const [t, setT] = useState<chats.Ttl>(chats.defaultTtl());
  return (
    <div class="default-ttl">
      <p class="small" id="dttl">New chats disappear after:</p>
      <div class="row" role="group" aria-labelledby="dttl">
        {([null, '1h', '1d', '1w'] as chats.Ttl[]).map((x) => <button key={String(x)} class={`seg ${t === x ? 'on' : ''}`} aria-pressed={t === x} onClick={() => { chats.setDefaultTtl(x); setT(x); }}>{x ?? 'never'}</button>)}
      </div>
      <p class="small muted">Applies to chats you start from now on; each chat can still change its own timer. Disappearing chats are deleted on this device when the time is up and are never put in a backup.</p>
    </div>
  );
}

function KeepStorage() {
  const [k, setK] = useState<Kept>();
  const [asked, setAsked] = useState(false);
  useEffect(() => { void keptState().then(setK); }, []);
  const old = deletesUnused(navigator.userAgent, matchMedia('(display-mode: standalone)').matches || !!(navigator as any).standalone);
  if (!k) return null;
  return (<div class="keep-storage">
    <p class="small muted">{k === 'kept' ? 'This browser has agreed not to delete your history on its own when the device runs low on space.' : 'Your history exists only on this device, and the browser may delete it when the device runs low on space.'}
      {old && ` Safari can also delete it when you use Safari for seven days without opening r0; adding r0 to your Home Screen avoids that (${HOW_HOME}).`}{(k !== 'kept' || old) && ' Keep a backup of chats you need.'}</p>
    {k === 'may-go' && <button class="btn ghost" onClick={async () => { setK(await askToKeep()); setAsked(true); }}>Ask the browser to keep it</button>}
    {asked && k === 'may-go' && <p class="small" role="status">The browser did not agree. Some browsers agree only after you have used or installed r0 for a while.</p>}
  </div>);
}

/** K1-fix: what happens when a message names a stock token and keldrin's record is not attached. */
function StockToggle() {
  const [m, setM] = useState<StockMode>(stockMode());
  const pick = (v: StockMode) => { setStockMode(v); setM(v); };
  return (
    <fieldset class="stock-mode"><legend class="small">Stock tokens (AMDc, NVDAc…) named in a message</legend>
      {([['ask', 'Ask before sending'], ['always', "Always check with keldrin before sending (only the token address is sent, through r0's relay)"], ['off', 'Never ask (a button under the answer still offers the check)']] as const).map(([v, label]) => (
        <label key={v} class="check"><input type="radio" name="stock-mode" checked={m === v} onChange={() => pick(v)} />{label}</label>))}
    </fieldset>
  );
}

function GuardToggle() {
  const [on, setOn] = useState(guardEnabled());
  return (
    <label class="check"><input type="checkbox" checked={on} onChange={(e) => { const v = (e.target as HTMLInputElement).checked; setGuardEnabled(v); setOn(v); }} />
      Warn before sending keys, recovery phrases, passwords, card numbers, email addresses, phone numbers, bank account numbers, wallet addresses and similar personal data (checked on this device only)</label>
  );
}

function ClipToggle() {
  const [on, setOn] = useState(clipClearOn());
  return (<>
    <label class="check"><input type="checkbox" checked={on} onChange={(e) => { const v = (e.target as HTMLInputElement).checked; setClipClearOn(v); setOn(v); }} />
      Clear copied answers and code from the clipboard after one minute</label>
    <p class="small muted clip-note">If your browser already lets r0 read the clipboard, r0 clears it only when it still holds what r0 copied. Otherwise r0 clears it only if this tab stayed in front the whole minute and nothing was copied or right-clicked in the page; something that reached the clipboard from outside the page in that minute (clipboard sync from another device, a clipboard manager, a screenshot tool) can be overwritten. If you left the tab, r0 leaves the clipboard alone unless it can read it. It cannot remove copies that clipboard history or clipboard sync already keep. Some browsers (Firefox, Safari) do not let a page write to the clipboard without a click; there nothing is cleared, and the app says so. Panic clears it at once by the same rules.</p>
  </>);
}

function SpellToggle() {
  const [on, setOn] = useState(spellcheckOn());
  return (<>
    <label class="check"><input type="checkbox" checked={on} onChange={(e) => { const v = (e.target as HTMLInputElement).checked; setSpellcheckOn(v); setOn(v); }} />
      Let the browser check spelling in r0's text fields (message box, personas, search, names)</label>
    <p class="small muted spell-note">Off by default. Some browsers send what you type to their maker to check it (Chrome's Enhanced spell check sends it to Google, Edge's Microsoft Editor to Microsoft), outside r0's encryption. Basic spell check stays on your device, but r0 cannot see which one your browser uses. Writing suggestions stay off either way.</p>
  </>);
}

function DoneNotice() {
  const [on, setOn] = useState(noticeOn()); const [msg, setMsg] = useState('');
  if (!noticeSupported()) return <p class="small muted">This browser cannot show notices. On an iPhone, add r0 to the Home Screen, then find this setting there.</p>;
  return (<>
    <label class="check"><input type="checkbox" checked={on} onChange={async (e) => { const want = (e.target as HTMLInputElement).checked; const m = await setNotice(want); setOn(noticeOn()); setMsg(m); }} />
      Tell me when an answer is ready while r0 is in the background</label>
    <p class="small muted">A notice on this device that says only "Your answer is ready." (or that it stopped), never any of the answer. No push service: if your phone stops r0 in the background, no notice comes.</p>
    {msg && <p class="small" role="status">{msg}</p>}
  </>);
}

function InstallApp() {
  const [st, setSt] = useState(installState()); const [msg, setMsg] = useState('');
  useEffect(() => onInstallChange(() => setSt(installState())), []);
  if (st === 'none' && !msg) return null;
  return (<>
    <h3>Install r0</h3>
    {st === 'installed' ? <p class="small muted">r0 runs as an installed app on this device.</p>
      : st === 'ios' ? <p class="small muted">In Safari, tap Share, then Add to Home Screen. r0 then opens from its own icon, and Safari keeps its stored chats (Safari deletes the data of sites you have not opened for a while).</p>
      : st === 'can' ? <><button class="btn ghost" onClick={async () => { setMsg(await installNow()); setSt(installState()); }}>Install r0 on this device</button>
        <p class="small muted">Adds r0 to your home screen or app list: it opens in its own window, keeps its stored chats longer, and other apps can share text and files to it. You confirm it first.</p></> : null}
    {msg && <p class="small" role="status">{msg}</p>}
  </>);
}

function TextSize() {
  const [v, setV] = useState(textSize());
  return (<>
    <Select label="Text size" value={v} options={TEXT_SIZES} onChange={(x) => { setTextSize(x); setV(x); }} />
    <p class="small muted">For this device. r0 also follows the text size set in your browser.</p>
  </>);
}

function Contrast() {
  const [v, setV] = useState(contrast());
  return (<>
    <Select label="Contrast" value={v} options={CONTRASTS} onChange={(x) => { setContrast(x); setV(x); }} />
    <p class="small muted">Stronger makes every border and grey text easier to see. For this device. r0 also follows the Increase contrast setting of your device.</p>
  </>);
}

/** PHALA-relay: which relay carries this device's requests, while /config offers the enclave relay. */
function RelaySetting({ cfg }: { cfg: Config }) {
  const [v, setV] = useState<RelayKind>(relayPref(cfg));
  const [down, setDown] = useState<RelayDown | undefined>();
  const [check, setCheck] = useState<RelayCheck | undefined>(lastRelayCheck());
  useEffect(() => onRelayDown((e) => { setDown(e); setCheck(lastRelayCheck()); }), []);
  // PHALA-relay2, REVIEW-D: shows the latest check of the clock (choosing the enclave relay above starts one); opening
  // Settings starts none, so its time says nothing either
  useEffect(() => onRelayCheck(setCheck), []);
  return (<>
    <Select label="Relay" value={v} options={[{ value: 'r0', label: 'r0' }, { value: 'enclave', label: 'Enclave at Phala' }]} onChange={(x) => { setRelayPref(x as RelayKind); setV(x as RelayKind); }} />
    <p class="small relay-line">{ENCLAVE_RELAY_LINE}</p>
    <p class="small muted">{v === 'enclave' ? ENCLAVE_RELAY_WORDS : R0_RELAY_WORDS}</p>
    {v === 'enclave' && <RelayCodeLines check={check} />}
    {v === 'enclave' && activeRelay(cfg) === 'r0' && <p class="small" role="status">For this session your messages go through r0's relay, as you chose.</p>}
    {down && <p class="small error" role="alert">{down.message}</p>}
  </>);
}

function StrictToggle() {
  const [on, setOn] = useState(strictMode());
  return (
    <label class="check"><input type="checkbox" checked={on} onChange={(e) => { const v = (e.target as HTMLInputElement).checked; setStrictMode(v); setOn(v); }} />
      Check the enclave again before every message, with a new nonce, and send only when every check passes (no warnings). Slower: each message waits for a full check.</label>
  );
}

function AutoQuickToggle({ names }: { names: string[] }) {
  const [on, setOn] = useState(autoQuickOn());
  return (
    <label class="check"><input type="checkbox" checked={on} onChange={(e) => { const v = (e.target as HTMLInputElement).checked; setAutoQuickOn(v); setOn(v); }} />
      Ask for short thinking by default, on models where r0 measured that it answers sooner{names.length ? ` (${names.join(', ')} today)` : ' (none listed today)'}. Simple questions get their first words a second or more earlier. For one hard question, turn on Think longer under the message box, or press Think longer on an answer. Sent only inside the encrypted message.</label>
  );
}

function IdentityHintToggle() {
  const [on, setOn] = useState(identityHintOn());
  return (
    <label class="check"><input type="checkbox" checked={on} onChange={(e) => { const v = (e.target as HTMLInputElement).checked; setIdentityHintOn(v); setOn(v); }} />
      Tell the model its own name in each request, inside the encrypted message (one short line). Models often guess their own name wrong. The badge is the proof, not the model's answer.</label>
  );
}

function CacheSaltToggle() {
  const [on, setOn] = useState(cacheSaltOn());
  return (
    <label class="check"><input type="checkbox" checked={on} onChange={(e) => { const v = (e.target as HTMLInputElement).checked; setCacheSaltOn(v); setOn(v); }} />
      Start each request with a random tag for its chat, so other users of the model cannot practically match your chat in its shared prompt cache (they could otherwise time requests to learn what was asked). The model sees the tag as one short line, about 30 to 40 tokens per request. This applies to every chat on this device from its next message; turns sent while it was off stay matchable until the provider's cache drops them.</label>
  );
}

function PaceToggle() {
  const [v, setV] = useState(paceSetting());
  const [saved, setSaved] = useState(paceChoice() === undefined && saveDataRequested());
  const [padUsed, setPadUsed] = useState<number>();
  useEffect(() => { padLast30().then(setPadUsed).catch(() => {}); }, []);
  return (<>
    <div class="pace-choice" role="radiogroup" aria-label="Hide answer timing">
      {(['standard', 'strict', 'off'] as const).map((k) => (
        <label class="check" key={k}><input type="radio" name="r0-pace" value={k} checked={v === k} onChange={() => { setPaceSetting(k); setV(k); setSaved(false); }} />{PACE_TEXT[k]}</label>
      ))}
    </div>
    <p class="small muted">Standard and Strict use more data: about 160 KB per second while the model is quiet, more for fast answers (4 MB of padding at that rate, then about 20 KB per second, at most 16 MB per answer; a longer answer goes on without padding and its panel says so). Applies to models at NEAR AI; other providers' answers are padded in size only.</p>
    {saved && <p class="small muted pace-savedata">Off by default here because your device asks to save data. Choose Standard to hide answer timing anyway.</p>}
    {padUsed !== undefined && <p class="small muted pad-used">Padding used {formatBytes(padUsed)} of data on this device in the last 30 days (counted here, never sent).</p>}
  </>
  );
}

function PinSettings({ cfg }: { cfg: Config }) {
  const [on, setOn] = useState<boolean>();
  const [root, setRoot] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [w, setW] = useState<WaitingBuild | null>();
  const supported = 'serviceWorker' in navigator && !!navigator.serviceWorker.controller;
  useEffect(() => {
    pinned().then(setOn);
    fetch('/build-manifest.json', { credentials: 'omit' }).then((r) => r.json()).then((m) => setRoot(typeof m.root === 'string' ? m.root : undefined)).catch(() => {});
  }, []);
  return (
    <div>
      <label class="check"><input type="checkbox" checked={!!on} disabled={!supported} onChange={async (e) => { const v = (e.target as HTMLInputElement).checked; await setPinned(v); setOn(v); setW(undefined); }} />
        Keep this app version until I accept a new one. A new version is offered only when its files match its manifest and its build root is in r0's public key log.</label>
      <p class="small muted">This guards against a build that r0 did not log, or one deployed by mistake, replacing yours unnoticed. It cannot stop a hostile server: browsers let a site replace its own offline worker and storage, so a server set on cheating can get around it. For that case, compare the build root on another device or with the published list.</p>
      {!supported && <p class="small muted">Needs the offline copy of the app (a service worker), which this browser has not installed yet. Reload once to install it.</p>}
      <p class="small muted">This version: build root <code>{root ? short(root) : 'unknown'}</code> (compare it on the <a href="#/integrity">Verify this app</a> page).</p>
      {on && <button class="btn ghost" disabled={busy} onClick={async () => { setBusy(true); try { setW((await waitingBuild(cfg)) ?? null); } finally { setBusy(false); } }}>{busy ? 'Checking…' : 'Check for a new version'}</button>}
      {w === null && <p class="small" role="status">No new version is waiting.</p>}
      {w && <WaitingInfo w={w} />}
    </div>
  );
}

/** The backup block of Settings, loaded when Settings opens (the backup code stays off the first screen). */
let BackupBox: typeof import('./Backup.tsx').Backup | undefined;

function LazyBackup({ onChanged, onBalance }: { onChanged: () => void; onBalance: () => void }) {
  const [, setReady] = useState(!!BackupBox);
  useEffect(() => { if (!BackupBox) void import('./Backup.tsx').then((x) => { BackupBox = x.Backup; setReady(true); }); }, []);
  return BackupBox ? <BackupBox onChanged={onChanged} onBalance={onBalance} /> : <div class="backup small muted">Loading…</div>;
}
