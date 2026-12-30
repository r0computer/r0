import { dirOf } from '../lib/bidi.ts';
import { enclaveOffered, relayPref, setRelayPref, activeRelay, onRelayDown, onRelayCheck, startRelayClock, ENCLAVE_RELAY_LINE, useR0ThisSession, setRelayChecker, lastRelayCheck, NOT_ANSWERING, USE_R0_ONCE, ENCLAVE_RELAY_WORDS, R0_RELAY_WORDS, type RelayKind, type RelayDown } from '../lib/relayChoice.ts';
import type { RelayCheck } from '../../../attest/src/relayWords.ts';
import { RelayCodeLines } from './RelayCodeLines.tsx';
// PHALA-relay: the enclave relay's check loads only when the enclave relay is chosen
setRelayChecker((c) => import('../lib/relayCheck.ts').then((m) => m.checkEnclaveRelay(c)));
setSealedLoader(() => import('../lib/sealTurn.ts')); // PHALA-shield
import { isLoadError, whyNotLoaded, UPDATED as STALE_UPDATED, OFFLINE as STALE_OFFLINE } from '../lib/stale.ts';
import { paced } from '../lib/paced.ts';
import { testBuyWords } from '../lib/payWords.ts';
import { Brand } from './Brand.tsx';
import { isPhone, useBackClose, useSwipeClose } from './dismiss.ts';
import { errorDoc } from '../../../attest/src/checkDocs.ts';
import { padLast30, formatBytes } from '../lib/padUsage.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { CHECK_MAX_AGE_MS } from '../lib/freshness.ts';
import { Fragment, type ComponentChildren } from 'preact';
import { loadConfig, refreshModels, cachedConfig, nCredits, providerName, startModel, type Config, type Model } from '../lib/api.ts';
import * as vault from '../lib/vault.ts';
import * as chats from '../lib/chats.ts';
import { recheckDue, revokedCount } from '../lib/revocation.ts';
import { strictMode, setStrictMode } from '../lib/strict.ts';
import { spellcheckOn, setSpellcheckOn, CODE_FIELD } from '../lib/typing.ts';
import { useTextField } from './useTyping.ts';
import { TEXT_SIZES, setTextSize, textSize } from '../lib/textSize.ts';
import { CONTRASTS, contrast, setContrast } from '../lib/contrast.ts';
import { OptsRow } from './OptsRow.tsx';
import { PageWarning } from './PageWarning.tsx';
import { quickOn, setQuickOn, effortFor, autoQuickOn, setAutoQuickOn, shortByDefault } from '../lib/quick.ts';
import { paceChoice, saveDataRequested, paceSetting, setPaceSetting, type PaceSetting } from '../lib/pace.ts';
import { cacheSaltOn, setCacheSaltOn } from '../lib/cacheSalt.ts';
import { identityHintOn, setIdentityHintOn } from '../lib/identityHint.ts';
import { pinned, setPinned, waitingBuild, useWaiting, type WaitingBuild } from '../lib/pin.ts';
import { loadEvidence } from '../lib/evidence.ts';
import { makeBundle } from '../../../attest/src/proofBundle.ts';
import { RECEIPT_WORDS, FULL_PROOF_WORDS, EVIDENCE_GONE } from '../../../attest/src/receiptWords.ts';
import type { Evidence } from '../../../attest/src/evidence.ts';
import * as credits from '../lib/credits.ts';
import * as sync from '../lib/sync.ts';
import { verifyModel, verifyAll, checkRows, cachedVerification, pickable, prefetchVerifier, contextLabel, renewCheck, type Verified } from '../lib/verify.ts';
import { keepWarm } from '../lib/warm.ts';
import { openModelsOnly } from '../../../attest/src/modelPolicy.ts';
import { ModelPicker, ShBadge } from './ModelPicker.tsx';
import { TTL_CHOICES } from './TtlPicker.tsx';
import { BigLine, MiniLine, lineKind, stateWords, useAgo, useMedia } from './Line.tsx';
import { ToolChip } from './ToolChip.tsx';
// APP-look: the Tools panel is not needed for the first screen; it loads on idle or on the first press of the plus
type ToolsMod = typeof import('./Tools.tsx');
let toolsMod: ToolsMod | undefined;
const loadTools = () => (toolsMod ? Promise.resolve(toolsMod) : import('./Tools.tsx').then((m) => (toolsMod = m)));
import { betterSibling, imageTarget, sameModelKey, webTarget } from '../lib/sameModel.ts';
import { Account } from './Account.tsx';
import { getWallet, inCoinbaseWallet, mainnetPayRefusal, type PayWallet } from '../lib/wallet.ts';
import { browserEth } from '../lib/browserWallet.ts';
import { lastChecks } from '../lib/lastChecks.ts';
import { loadSpeeds, type SpeedLog } from '../lib/speed.ts';
import { History } from './History.tsx';
import { panicWipe, listenForPanic, checkOnResume, erasedHere } from '../lib/panic.ts';
import { runTurn } from '../lib/send.ts';
import { DOUBT_WAIT_MS } from '../../../attest/src/creditSettle.ts';
import { SearchNotice, SearchElsewhere, SearchRecord } from './WebSearch.tsx';
import { readDocument, DOC_ACCEPT, NoTextInPdf, docSummary, MAX_PDF_BYTES, MAX_TEXT_BYTES } from '../lib/docs.ts';
import { isAudioFile, audioModel, transcribe, sizeText } from '../lib/transcribe.ts';
import { imageModel } from '../lib/imagegen.ts';
import { GuardPanel } from './GuardPanel.tsx';
import { ImagePanel } from './ImagePanel.tsx';
import { ReadAloud } from './ReadAloud.tsx';
import { readImage, fitImage, imageCap, isImageFile, dataUrl, IMAGE_TYPES, MAX_IMAGES, type ImageAttachment } from '../lib/images.ts';
import { stripInvisible } from '../lib/hiddenText.ts';
import { visible as visibleChars } from '../lib/linkCheck.ts';
import { cleanPaste, pasteNote } from '../lib/paste.ts';
import { DocChips, attached, type AttachedDoc } from './DocChips.tsx';
import { ImageChips, ImagesElsewhere } from './ImageChips.tsx';
import { docsOf, docFields, imagesOf, nameList, MAX_DOCS } from '../lib/msgDocs.ts';
import { matchStocks, keptStockList, type StockHit } from '../lib/stockMatch.ts';
import { stockMode, setStockMode, missingRecords, fetchRecords, isRecord, type StockMode } from '../lib/stockAuto.ts';
import { Badge, VerifySheet, stateLabel, DocLink, badgeLong } from './Badge.tsx';
import { CheckedSheet } from './Checked.tsx';
import { shortName } from '../lib/shortName.ts';
import { messageRows } from '../lib/messagePanel.ts';
import type { Check } from '../../../attest/src/types.ts';
import type { LastReceipt } from '../lib/lastReceipt.ts';
import { Markdown } from './md.tsx';
import { Icon } from './icons.tsx';
// U-social: r0's public accounts (plain links, opened in a new tab; nothing is loaded from them).
import { AccountMenu, PanicButton } from './AccountMenu.tsx';
import { Onboarding } from './Onboarding.tsx';
import { MessageVerify, AnswerRow, type AnswerActions } from './MessagePanel.tsx';
import { ImportChats } from './ImportChats.tsx';
import { SOURCE_NAME } from '../lib/importChats.ts';
import { copyChat } from './md.tsx';
import { COPY_NOTE } from '../lib/clipboard.ts';
import { clipClearOn, setClipClearOn, disposeClip, onClipResult, onCopyFailed, COPY_BLOCKED, writeClip } from '../lib/clipboard.ts';
import { withUserMessage, forRegenerate, editDraft, lastUserIndex, useAlt, compareOptions, compareTarget, keepEarlier, replacementFor, waitsForShielded } from '../lib/turns.ts';
/** SA-shieldrefresh: how often a tab without a Shielded list asks for it again while a Shielded chat is open. */
const SHIELDED_RETRY_MS = Number(localStorage.getItem('r0-shielded-retry-ms')) || 20_000; // shorter only in tests
import { roughTokens, weigh } from '../lib/limits.ts';
import { PAGE_CLOSED_TEXT } from '../lib/netError.ts';
import { sendEnter, touchKeyboardOnly, SHORTCUTS, display, globalAction } from '../lib/shortcuts.ts';
import { isOnboarded, introRoute } from '../lib/onboarding.ts';
import * as personas from '../lib/personas.ts';
import { GUIDE_ID, autoGuide } from '../lib/r0guide.ts';
import { PersonasSheet, FolderSheet } from './Personas.tsx';
import { MemorySheet, type Draft as MemoryDraft } from './Memory.tsx';
import { ConnectPage, ConnectionsSheet } from './Connect.tsx';
import { pendingIdOf } from '../lib/connect.ts';
import * as memory from '../lib/memory.ts';
import type { Folder } from '../lib/organize.ts';
import { StockChips } from './StockChip.tsx';
import { SvagChip } from './SvagChip.tsx';
import { takeSvagFresh, SVAG_EXAMPLES } from '../lib/svagLink.ts';
import { takeWith, withPersona, ROOMS_PREFIX, ALONE_LINE } from '../lib/withLink.ts';
import { SwapChip, SwapSheet, TradeLimit, readOrder, mayBeOrder } from './Swap.tsx';
import { DEFAULT_QUESTION as WALLET_QUESTION } from '../lib/walletQuestion.ts';
const TX_QUESTION = 'What does this do if I sign it, and what could go wrong? Explain in plain words. No buy or sell advice.';
const STOCK_QUESTION = 'Explain this record in plain words: what is verified, what needs review, what is unknown. No buy or sell advice.';
const APPROVALS_QUESTION = 'Explain these approvals in plain words: who may take which tokens, which look risky and why. No buy or sell advice.';
const TOKEN_QUESTION = 'Explain these facts about the token in plain words: what is known, what is unknown, and what the flags mean. No buy or sell advice.';
import { Usage } from './Usage.tsx';
import { isLow, span } from '../lib/usage.ts';
import { keepQuietly, keptState, askToKeep, deletesUnused, homeTipFor, homeTipText, homeTipDismissed, dismissHomeTip, HOW_HOME, type Kept } from '../lib/keepStorage.ts';
import { VoiceButton, VoicePanel, VoiceSettings, useVoice } from './Voice.tsx';
import { scan, redact, describe as describeFindings, guardEnabled, setGuardEnabled, type Finding } from '../lib/promptGuard.ts';
import type { Receipt } from '../../../attest/src/receipt.ts';
import { anchorWords, explorerTx, type AnchorOutcome } from '../../../attest/src/anchorCheck.ts';
import { receiptLink, shareableReceipt } from '../../../attest/src/receiptLink.ts';
import { LinkSheet } from './LinkSheet.tsx';
import { useFollow } from './follow.ts';
import { useFound } from './found.ts';
import { dropAll } from '../lib/unfinished.ts';
import { terms, type Hit } from '../lib/search.ts';
import { LOCK_CHOICES, lockAfter, lockLabel, setLockAfter, watchIdle } from '../lib/autoLock.ts';
import { draftIsPrivate, draftToKeep, keepDraft, loadDraft } from '../lib/draft.ts';
import { setLinkTexts, conversationTexts } from '../lib/linkCheck.ts';
import { Select } from './Select.tsx';
import { ShieldPanel, ShieldHide, ShieldInvite, preview as shieldPreview } from './ShieldPanel.tsx';
import { loadShieldWords } from '../lib/shield.ts';
import { policyAccepted, acceptPolicy } from '../lib/shieldPolicy.ts';
import { trialOpen, claimTrial, inTrial, trialCount } from '../lib/shieldTrial.ts';
/** SA-sharedip: localStorage key prefix (+ UTC day) for a free-credit claim refused at start. */
const FREE_REFUSED = credits.FREE_REFUSED;
const FREE_WAIT_NOTE = 'Your free credits for today have not arrived yet: r0 could not be reached. They are asked for again on their own.';
const SHARED_FREE_NOTE = "Today's free credits for your network address were already taken. Phone networks, offices and VPNs often share one address.";
/** FREE-day: the free credits for everyone together are used up today. */
const ALL_FREE_NOTE = "Today's free credits for everyone are used up. New ones come at 00:00 UTC.";
import { invite as inviteState, NO_INVITE } from '../lib/shieldTickets.ts';
import { hideList, setHideList, isShielded, shieldedModels, SHIELDED_LINE, SHIELDED_EMPTY, VERIFIED_EMPTY, needsPreview, alwaysPreview, setSealedLoader, type ChatShield } from '../lib/shieldTurn.ts';
import { offlineNow, OFFLINE_NOTE, OFFLINE_NOW } from '../lib/online.ts';
import { saveFile, sizeLabel } from '../lib/download.ts';
import { untilUtcMidnight } from '../lib/utcReset.ts';
import { isDeclined } from '../lib/walletAsk.ts';
import { previewNote } from '../lib/tradePreview.ts';
import { useBrowserEth } from '../lib/browserWallet.ts';
import { keepAwake } from '../lib/wakeLock.ts';
import { answerEnded, noticeOn, noticeSupported, setNotice } from '../lib/doneNotice.ts';
import { endedText, msgHeading } from '../lib/answerAnnounce.ts';
import { focusLost, keepFocusIn } from '../lib/focusLost.ts';
import { installState, installNow, onInstallChange } from '../lib/installApp.ts';
import { sharedNow, sharedText, SHARE_LOST, type Shared } from '../lib/shareTarget.ts';
import { localDateTime, localTime } from '../lib/localTime.ts';

function useHash() {
  const [h, setH] = useState(location.hash);
  useEffect(() => { const f = () => setH(location.hash); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  return h;
}

/** U4: the info pages load when opened, so the first screen needs less code. */
/** While loading, the page already has its real heading (one h1 per page, as the a11y test requires). */
// NIGHT-1al: the in-app browser note (detection, words, buttons) loads after the first screen; the first-load budget
// (scripts/app-weight.mjs) has no room for it. Until it has loaded nothing is shown, and a failed load shows nothing.
type InAppMod = typeof import('./InAppNote.tsx');
let inAppMod: InAppMod | undefined;
function useInApp(): { m?: InAppMod; x?: ReturnType<InAppMod['here']> } {
  const [m, setM] = useState(() => inAppMod);
  useEffect(() => { if (!m) import('./InAppNote.tsx').then((x) => { inAppMod = x; setM(() => x); }).catch(() => {}); }, []);
  return useMemo(() => ({ m, x: m?.here(!!browserEth()) }), [m]);
}

function lazyPage<P>(title: string, load: () => Promise<(p: P) => any>) {
  let loaded: ((p: P) => any) | undefined;
  return function Lazy(props: P & {}) {
    const [C, setC] = useState(() => loaded);
    const [failed, setFailed] = useState<'updated' | 'offline'>();
    useEffect(() => { if (!C) load().then((c) => { loaded = c; setC(() => c); }).catch(async () => setFailed(await whyNotLoaded())); }, []);
    if (C) return <C {...props} />;
    return <div class="page" aria-busy={!failed}><h1>{title}</h1><p class="muted" role="status">{failed === 'updated' ? STALE_UPDATED : failed ? 'This page could not be loaded. Check the connection and reload.' : 'Loading…'}</p>
      {failed && <button type="button" onClick={() => location.reload()}>Reload</button>}</div>;
  };
}
const VerifyPage = lazyPage<{}>('Verify an answer receipt', () => import('./VerifyPage.tsx').then((m) => m.VerifyPage as any));
const HowPage = lazyPage<{}>('How r0 keeps your chats private', () => import('./HowPage.tsx').then((m) => m.HowPage as any));
const IntegrityPage = lazyPage<{ cfg?: Config }>('Verify this app', () => import('./IntegrityPage.tsx').then((m) => m.IntegrityPage as any));
const StatusPage = lazyPage<{}>('Status', () => import('./StatusPage.tsx').then((m) => m.StatusPage as any));
// SA-weight: the unlisted launch planner (and the launch card code under it) loads only on #/launch, not with the chat.
const LaunchPlan = lazyPage<{ cfg: Config }>('Launch card', () => import('./LaunchPlan.tsx').then((m) => m.LaunchPlan as any));

export { Sheet, useFocusTrap } from './Sheet.tsx';
import { Sheet, useFocusTrap } from './Sheet.tsx';

const download = saveFile;

const PAGES = ['#/verify', '#/how', '#/integrity', '#/status', '#/intro'];
const onInfoPage = () => PAGES.some((p) => location.hash.startsWith(p));
function infoPage(hash: string, cfg?: Config) {
  if (hash.startsWith('#/verify')) return <VerifyPage />;
  if (hash.startsWith('#/how')) return <HowPage />;
  if (hash.startsWith('#/integrity')) return <IntegrityPage cfg={cfg} />;
  if (hash.startsWith('#/status')) return <StatusPage />;
  if (hash.startsWith('#/intro')) return <Onboarding demo={cfg?.mode === 'demo'} providers={cfg?.providers} onDone={() => { location.hash = '#/'; }} />;
  return undefined;
}

const OFFLINE = 'You are offline. Your chats are on this device; sending needs a connection.';

export function App() {
  const hash = useHash();
  const [cfg, setCfg] = useState<Config | undefined>(cachedConfig());
  const [err, setErr] = useState('');
  const [phase, setPhase] = useState<'loading' | 'setup' | 'locked' | 'ready' | 'wiped'>('loading');
  const [wipe, setWipe] = useState<{ removed: string[]; syncLeft?: boolean; elsewhere?: boolean; dbBlocked?: boolean; shredLeft?: boolean }>();
  const [intro, setIntro] = useState(!isOnboarded());
  const [why, setWhy] = useState(''); // said on the lock screen when r0 locked itself
  useEffect(() => {
    // U4: once the first screen is up, fetch the verifier code (then the credit token code) in the background, so the
    // check after unlock does not wait for the download. Nothing runs until a check starts.
    const idle = (f: () => void) => ((globalThis as any).requestIdleCallback ? (globalThis as any).requestIdleCallback(f, { timeout: 2000 }) : setTimeout(f, 300));
    idle(() => { void prefetchVerifier().then(() => import('../../../attest/src/credits.ts')).catch(() => {}); });
    idle(() => { void loadTools().catch(() => {}); });
    const load = () => { void loadConfig().then((c) => { setCfg(c); setErr(''); }).catch((e) => setErr(navigator.onLine ? e.message : OFFLINE)); };
    load();
    addEventListener('online', load); // started offline: the configuration is fetched once there is a connection
    vault.getMeta().then((m) => setPhase(m ? 'locked' : 'setup'));
    // Review 105a: a panic in another tab erases this tab too; an upgrade in another tab locks this one.
    const stop = listenForPanic(() => { setWipe({ removed: [], elsewhere: true }); setPhase('wiped'); });
    // Review 110: a deletion by another tab (even one this tab blocked while frozen) is an erase, not a lock.
    const off = vault.onClosedElsewhere((why) => {
      if (why === 'erased') erasedHere(() => { setWipe({ removed: [], elsewhere: true }); setPhase('wiped'); });
      else { chats.dropSearchCache(); dropAll(); setPhase((p) => (p === 'ready' ? 'locked' : p)); }
    });
    // Self-audit 2026-12-22: the model list follows the gateway's hourly checks in an open tab too (every 20 minutes
    // while shown, and when the tab is shown again after 10 minutes); only the model lists change, never the keys.
    const period = Number(localStorage.getItem('r0-models-refresh-ms')) || 20 * 60_000; // shorter only in tests
    let last = Date.now();
    const fresh = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < period / 2) return;
      last = Date.now();
      void refreshModels().then((c) => { if (c) setCfg(c); }).catch(() => {}); // offline: the next try
    };
    const every = setInterval(fresh, period);
    document.addEventListener('visibilitychange', fresh);
    return () => { stop(); off(); removeEventListener('online', load); clearInterval(every); document.removeEventListener('visibilitychange', fresh); };
  }, []);
  // Item 107: a tab coming back from the background or the back-forward cache checks that its vault still exists.
  useEffect(() => {
    const check = () => { if (document.visibilityState === 'visible') void checkOnResume(phase === 'ready' || phase === 'locked', () => { setWipe({ removed: [], elsewhere: true }); setPhase('wiped'); }); };
    const evs = ['visibilitychange', 'pageshow', 'resume', 'focus'] as const;
    for (const e of evs) (e === 'visibilitychange' || e === 'resume' ? document : window).addEventListener(e, check);
    return () => { for (const e of evs) (e === 'visibilitychange' || e === 'resume' ? document : window).removeEventListener(e, check); };
  }, [phase]);
  // U4: while the lock (or first-run) screen is up, check the model a new chat starts with, so the first message
  // does not wait for the check after unlock. Reads nothing from the vault; the result is only kept in memory (and in
  // the existing last-check labels), exactly as the check after unlock would.
  useEffect(() => {
    if (!cfg || (phase !== 'locked' && phase !== 'setup')) return;
    const first = startModel(cfg, openModelsOnly(cfg.models))?.id;
    if (first) void verifyModel(cfg, first).catch(() => {});
    // U-speed: a phone that reopens r0 on its lock screen hours later renews that check at once, not after unlock.
    return keepWarm({ model: () => first, renew: (m) => renewCheck(cfg, m), hold: strictMode });
  }, [cfg, phase]);
  // U-pagekeep: an info page covers the chat, it does not close it: an answer goes on being written and an incognito
  // chat is still there afterwards. A page opened directly (a link) starts nothing behind it.
  const page = infoPage(hash, cfg);
  const entered = useRef(false);
  if (!page) entered.current = true;
  return <>
    {entered.current && <div class="screen" key="screen" hidden={!!page}>{screen()}</div>}
    {page && <div class="screen" key="page">{page}</div>}
  </>;
  function screen() {
  if (phase === 'wiped') return <Wiped w={wipe} />;
  if (phase === 'loading' && !(intro && introRoute(hash))) return <div class="center"><Brand size={28} /></div>;
  if (phase === 'loading' || (phase === 'setup' && intro)) return <Onboarding demo={cfg?.mode === 'demo'} providers={cfg?.providers} onDone={() => setIntro(false)} />;
  if (phase === 'setup') return <Setup cfg={cfg} onDone={() => setPhase('ready')} />;
  if (phase === 'locked') return <Unlock why={why} onDone={() => { setWhy(''); setPhase('ready'); }} onReset={() => setPhase('setup')} />;
  if (!cfg) return <div class="center col"><Brand size={28} as="b" /><p role="status">{err || 'Connecting…'}</p>{err && <button class="btn ghost" onClick={() => { setErr(''); void loadConfig().then(setCfg).catch((e) => setErr(navigator.onLine ? e.message : OFFLINE)); }}>Try again</button>}</div>;
  // M1b: the consent page of r0's remote MCP server needs the unlocked vault (credits), so it comes after unlock.
  const connectId = pendingIdOf(hash);
  if (connectId) return <ConnectPage cfg={cfg} id={connectId} onDone={() => { location.hash = '#/'; }} />;
  // LCARD: the creator's launch-plan page (unlisted) needs the open vault for credits and its stored plan.
  if (hash.startsWith('#/launch')) return <LaunchPlan cfg={cfg} />;
  return <Main cfg={cfg} onCfg={setCfg} onLock={(reason = '') => { void disposeClip(); chats.dropSearchCache(); dropAll(); vault.lock(); setWhy(reason); setPhase('locked'); }} onWiped={() => { void disposeClip(); chats.dropSearchCache(); dropAll(); setPhase('setup'); }} onPanic={async () => { const c = disposeClip(true); const w = await panicWipe(cfg); await c.catch(() => {}); setWipe(w); setPhase('wiped'); }} offlineMsg={err} />;
  }
}

/** NIGHT-54a: set on the first-run screen by "I already use r0 on another device"; the main screen then opens Sync's
 *  code field once. Memory only: a reload before the lock is chosen simply shows the choice again. */
let joinOnStart = false;

/** U3: first run. APP-look (app-look/screens2, Setup.html): the key picture, "The key is yours", one white button
 *  (a passkey where the browser offers one, else "Start without a lock", today's device key), and everything else of
 *  today one tap deeper in "Other ways": the wallet signature, "I already use r0 on another device", How it works,
 *  Verify a receipt and today's longer words about each choice. The live count of models is at the end of the model
 *  list. Notes for in-app browsers and Coinbase Wallet, and errors, stand above the buttons, one at a time. */
const SETUP_LEAD = 'Verifiable privacy for AI. No account. Messages to Verified models are encrypted to a verified hardware enclave, and your history stays encrypted on this device.';
function Setup({ onDone }: { onDone: () => void; cfg?: Config }) {
  useBrowserEth(); // NIGHT-2d: draw again when a wallet turns up late
  const [busy, setBusy] = useState(''); const [e, setE] = useState('');
  const [pk, setPk] = useState<boolean>();
  const [ways, setWays] = useState(false);
  const [other, setOther] = useState(false); // NIGHT-54a
  useEffect(() => { vault.passkeySupported().then(setPk).catch(() => setPk(false)); }, []);
  const go = async (m: 'passkey' | 'wallet' | 'device') => {
    setBusy(m); setE('');
    try { await (m === 'passkey' ? vault.setupPasskey() : m === 'wallet' ? vault.setupWallet() : vault.setupDevice()); onDone(); }
    catch (x: any) {
      // FIX-wallet4100: a wallet failure says what happened in one sentence and that the device key works at once
      if (x?.name === vault.NO_PRF) { setPk(false); setE(`${x.message} Tap "Start without a lock" to start at once.`); return; } // NIGHT-1f
      setE(x?.name === 'NotAllowedError' ? 'The passkey prompt was closed or timed out. Try again, or start with a device key and add a passkey later in Account.'
        : m === 'wallet' ? `${x?.message ?? String(x)}${isDeclined(x) ? '' : ' "Start without a lock" works right away, no wallet needed.'}` : x.message ?? String(x));
    } finally { setBusy(''); }
  };
  const wallet = () => { setWays(false); void go('wallet'); };
  const { m: ia, x: inApp } = useInApp(); // NIGHT-1al
  // SA-keyboard: after the intro's last button the screen changes under the focus, which falls to <body>; start at the
  // heading, as each intro step does, so a screen reader reads this screen and Tab goes on to its choices.
  const top = useRef<HTMLDivElement>(null);
  // (tabIndex is rendered, not set from here: r0's page watch rightly reports any attribute changed outside rendering)
  useEffect(() => { top.current?.querySelector('h1')?.focus({ preventScroll: true }); }, []);
  // one note at a time above the buttons: an error first, then the in-app browser, then Coinbase Wallet
  const note = e ? <p class="error" role="alert">{e}</p>
    : ia && inApp ? <div class="inapp-box small" role="note"><ia.InAppNote x={inApp} copy={writeClip} /></div>
    : inCoinbaseWallet() ? <p class="small muted setup-note" role="note">You are in Coinbase Wallet's browser. History saved here stays here: Safari or Chrome on this phone will not show it. To move it later, use a backup or sync in Settings.</p>
    : null;
  return (
    <div class="onboard setup2" ref={top}>
      <div class="i2-top">
        <Brand size={24} />
        <a class="i2-skip" href="#/intro">Replay intro</a>
      </div>
      <div class="i2-film"><img class="i2-media" src={`${import.meta.env.BASE_URL}robot/key.webp`} alt="" width={780} height={600} decoding="async" /></div>
      <div class="i2-line" aria-hidden="true"><i /><i class="g" /></div>
      <ul class="i2-pairs two" aria-label="Who has the key">
        <li class="on"><b>you</b><span>have the key</span></li>
        <li><b>r0</b><span>doesn’t</span></li>
      </ul>
      <div class="i2-text setup-text">
        <h1 class="intro-h" tabIndex={-1}>The key is yours</h1>
        <p class="i2-sentence">It locks your history on this device. Lose it and nobody can bring your chats back, not even us.</p>
      </div>
      <div class="setup-go">
        {note}
        {pk !== false && <button class="btn block setup-w" disabled={!!busy || pk === undefined} onClick={() => go('passkey')}>{busy === 'passkey' ? 'Waiting for passkey…' : 'Use a passkey'}</button>}
        {pk !== false && <p class="small muted setup-sub">Your face, fingerprint or PIN</p>}
        <button class={`btn block ${pk === false ? 'setup-w' : 'ghost'}`} disabled={!!busy} onClick={() => go('device')}>Start without a lock</button>
        <button class="link setup-ways" aria-haspopup="dialog" onClick={() => setWays(true)}>{busy === 'wallet' ? 'Waiting for wallet…' : 'Other ways'}</button>
      </div>
      {ways && <Sheet title="Other ways" onClose={() => setWays(false)}>
        <div class="setup-sheet">
          <button class="srow" disabled={!!busy} onClick={wallet}><span>Use a wallet signature</span><Icon name="next" size={16} /></button>
          <p class="small muted srow-note">Your Ethereum wallet signs a fixed message; the signature never leaves this device.</p>
          {!other ? <button class="srow" aria-expanded="false" onClick={() => { setOther(true); joinOnStart = true; }}><span>I already use r0 on another device</span><Icon name="next" size={16} /></button>
            : <p class="small callout" role="note">Each device has its own lock: choose one above. Then r0 opens Sync, where you type the sync code from your other device (there: Settings, Sync, Show sync code). Your chats, folders, personas and address book come over. Credits and wallets kept in r0 do not sync: on the other device, a backup that includes credits (Settings, Back up) moves them here.</p>}
          <a class="srow" href="#/how" onClick={() => setWays(false)}><span>How it works</span><Icon name="next" size={16} /></a>
          <a class="srow" href="#/verify" onClick={() => setWays(false)}><span>Verify a receipt</span><Icon name="next" size={16} /></a>
          <h3 class="sgroup">About these choices</h3>
          <p class="small muted">{SETUP_LEAD}</p>
          {pk !== false && <p class="small muted"><b>Use a passkey</b> (recommended): Your fingerprint, face or device PIN unlocks it. The key is derived on this device each time and never stored.</p>}
          <p class="small muted"><b>Start without a lock</b>{pk === false ? '' : ' (no extra lock)'}: Starts at once. The key stays on this device; you can switch to a passkey later in Account.{pk === false ? ' This browser offers no passkey with the needed extension.' : ''}</p>
          <p class="small muted">If you lose the key, your history cannot be recovered, by you or by us.</p>
        </div>
      </Sheet>}
    </div>
  );
}

function Unlock({ why, onDone, onReset }: { why: string; onDone: () => void; onReset: () => void }) {
  const [e, setE] = useState(''); const [m, setM] = useState<string>(); const [busy, setBusy] = useState(false);
  const [addr, setAddr] = useState<string>(); // NIGHT-2l: the wallet that locked the history, named on the screen
  const eth = useBrowserEth(); // drawn again when a wallet turns up late
  const go = () => {
    setBusy(true); setE('');
    vault.unlock().then(onDone).catch((x) => { setE(x?.name === 'NotAllowedError' ? 'The passkey prompt was closed or timed out, or this device does not have the passkey. Your history is unchanged: try again.' : x?.message ?? String(x)); setBusy(false); });
  };
  useEffect(() => { vault.getMeta().then((x) => { setM(x?.method); setAddr(x?.method === 'wallet' && typeof x.address === 'string' ? x.address : undefined); if (x?.method === 'device') vault.unlock().then(onDone).catch((er) => setE(er.message)); }); }, []);
  return (
    <div class="onboard">
      <Brand as="h1" size={28} />
      <p>Your history is locked{m ? ` with a ${m === 'wallet' ? 'wallet signature' : m}` : ''}{addr ? ` from ${addr.slice(0, 6)}…${addr.slice(-4)}` : ''}.</p>
      {m === 'wallet' && !eth && !e && <p class="small warn-text" role="status">No wallet found in this browser yet. Turn on the wallet extension that holds {addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : 'that account'}; this screen notices it. The history stays only in this browser, so open r0 here, not in another browser or app.</p>}
      {why && <p class="small muted" role="status">{why}</p>}
      <button class="btn block" disabled={busy} onClick={go}>{busy ? (m === 'wallet' ? 'Waiting for wallet…' : 'Waiting for passkey…') : 'Unlock'}</button>
      {e && <p class="error" role="alert">{e}</p>}
      <button class="link danger" onClick={async () => { if (confirm('Delete all local chats, credits and receipts on this device? This cannot be undone.')) { await panicWipe(); onReset(); } }}>Forgot it? Erase this device's vault</button>
    </div>
  );
}

/** Item 136: an answer that contains invisible Unicode says so; Copy leaves the characters out (clipboard.ts). */
function InvisibleNote({ text }: { text: string }) {
  const inv = useMemo(() => stripInvisible(text), [text]);
  if (!inv.count) return null;
  return <details class="small invisible-note">
    <summary>This answer contains {inv.count} invisible character{inv.count === 1 ? '' : 's'}. Copy leaves {inv.count === 1 ? 'it' : 'them'} out.</summary>
    <p class="mono wrap">{visibleChars(inv.removed).slice(0, 2000)}</p>
  </details>;
}

const OPEN_CHAT = 'r0-open-chat';
const openChat = (): string => { try { const id = sessionStorage.getItem(OPEN_CHAT) ?? ''; return /^[0-9a-f]{16}$/.test(id) ? id : ''; } catch { return ''; } };
function rememberChat(c: chats.Chat) {
  try { if (c.incognito || !c.messages.length) sessionStorage.removeItem(OPEN_CHAT); else sessionStorage.setItem(OPEN_CHAT, c.id); } catch { /* storage blocked */ }
}

function Main({ cfg, onCfg, onLock, onWiped, onPanic, offlineMsg }: { cfg: Config; onCfg: (c: Config) => void; onLock: (reason?: string) => void; onWiped: () => void; onPanic: () => void; offlineMsg: string }) {
  const [list, setList] = useState<chats.ChatIndexItem[]>([]);
  const [relayNote, setRelayNote] = useState(''); // PHALA-relay: after "Use r0's relay for this session"
  // NIGHT-1s: iPhone / iPad Safari outside the Home Screen deletes unvisited sites' storage: say so once, with how.
  // NIGHT-1al: inside a social app's own browser the Home Screen tip cannot be followed; that note comes instead.
  const { m: ia, x: inApp } = useInApp();
  const homeTipDevice = useMemo(() => homeTipFor(navigator.userAgent, matchMedia('(display-mode: standalone)').matches || !!(navigator as any).standalone, navigator.maxTouchPoints ?? 0), []);
  const [homeTip, setHomeTip] = useState(false);
  const models = openModelsOnly(cfg.models); // same closed-model rule as the gateway, applied again here
  const shModels = shieldedModels(cfg); // S1c: empty until r0's server switches Shielded mode on
  const [chat, setChat] = useState<chats.Chat>(() => chats.newChat(startModel(cfg, models)?.id ?? ''));
  const [svagChat] = useState(() => (takeSvagFresh() ? chat.id : undefined)); // SVAG-in: the chat #/svag opened shows its three examples
  // ROOMS ALONE: #/with/<agent id> opened the app: a new chat with that agent's four answers as its persona
  const [withNote, setWithNote] = useState('');
  useEffect(() => { const id = takeWith(); if (!id) return; withPersona(id).then((p) => { if (p) setChat((c) => (c.messages.length ? c : { ...chats.newChat(c.model), persona: p })); else setWithNote('That agent of r0 rooms was not found, or it has no character to talk with.'); }, () => setWithNote('The house of r0 rooms did not answer; try the link again.')); }, []);
  const curModel = models.find((m) => m.id === chat.model);
  const [vmap, setVmap] = useState<Record<string, Verified | undefined>>({});
  const [last] = useState(() => lastChecks(models.map((m) => m.id))); // P3: labels only, read once at start
  const [speeds, setSpeeds] = useState<SpeedLog>({}); // U1: measured on this device
  const note1 = (id: string, x: Verified) => setVmap((m) => ({ ...m, [id]: x }));
  // The check shown in the header, kept with the model it is for: a slow check that ends after another model was picked
  // must not appear under that one's name.
  const [vOf, setVOf] = useState<{ id: string; v?: Verified }>({ id: chat.model, v: cachedVerification(chat.model) });
  const v = vOf.id === chat.model ? vOf.v : vmap[chat.model];
  const setV = (id: string, x: Verified) => setVOf((o) => (id === modelNow.current ? { id, v: x } : o));
  const modelNow = useRef(chat.model); modelNow.current = chat.model;
  const [busyOf, setBusyOf] = useState<string[]>([]);
  const vBusy = busyOf.includes(chat.model);
  const [shareOf, setShareOf] = useState<Receipt>();
  const [joinSync] = useState(() => { const j = joinOnStart; joinOnStart = false; return j; }); // NIGHT-54a
  const [sheet, setSheet] = useState<'' | 'share' | 'verify' | 'account' | 'credits' | 'settings' | 'receipt' | 'noreceipt' | 'keys' | 'personas' | 'folder' | 'wallet' | 'swap' | 'memory' | 'connections'>(joinSync ? 'settings' : '');
  const [memSeed, setMemSeed] = useState<MemoryDraft>();
  const [memCount, setMemCount] = useState(0); // U-memory: notes in use (0 when memory is off), for the empty chat's line
  const memHeld = useRef<{ on: boolean; items: memory.Memory[] }>({ on: false, items: [] }); // picked from without awaiting
  const loadMemCount = () => Promise.all([memory.list(), memory.isOn()]).then(([items, on]) => { memHeld.current = { on, items }; setMemCount(on ? items.length : 0); }).catch(() => {});
  useEffect(() => { const f = () => { if (vault.isUnlocked()) void loadMemCount(); }; addEventListener('focus', f); return () => removeEventListener('focus', f); }, []);
  const [folderEdit, setFolderEdit] = useState<Folder>();
  const [swapIntent, setSwapIntent] = useState<import('../lib/swap.ts').Intent>();
  const [swapNote, setSwapNote] = useState<string>();
  // U-r0guide: the guide's text names how many models the app lists now (one per model, not per provider)
  const liveModels = cfg && cfg.mode !== 'demo' ? new Set(openModelsOnly(cfg.models).map((m) => sameModelKey(m))).size : 0;
  personas.setLiveModels(liveModels);
  const [plist, setPlist] = useState<personas.Persona[]>(personas.builtins());
  const loadPersonas = async () => setPlist(await personas.all());
  useEffect(() => { setPlist((l) => l.map((p) => (p.id === GUIDE_ID ? personas.builtins()[0] : p))); }, [liveModels]);
  const [receipt, setReceipt] = useState<Receipt>();
  const [receiptNonce, setReceiptNonce] = useState<string>();
  const [receiptMsg, setReceiptMsg] = useState<chats.Msg>();
  const [drawer, setDrawer] = useState(false);
  const [bal, setBal] = useState(0);
  const [streaming, setStreaming] = useState(false);
  const [draft, setDraft] = useState('');
  // W-trade: true once text the user did not type (a paste, a transcript) is in the draft; cleared when it is emptied.
  // Mainnet swaps are read only from typed words, so a copied answer, a page or an audio file cannot word a trade.
  const [untyped, setUntyped] = useState(false);
  useEffect(() => { if (!draft.trim()) setUntyped(false); }, [draft]);
  const [imgs, setImgs] = useState<ImageAttachment[]>([]);
  const imgsNow = useRef(imgs); imgsNow.current = imgs;
  // P6f: an audio file waiting to be transcribed (never sent to the chat model itself)
  const [imgTool, setImgTool] = useState(false); // P6g: the "Image" tool panel is open
  const [audio, setAudio] = useState<{ name: string; type: string; bytes: Uint8Array; busy?: boolean }>();
  const [docs, setDocs] = useState<AttachedDoc[]>([]);
  const docsNow = useRef(docs); docsNow.current = docs;
  const [reading, setReading] = useState<string[]>([]); // files being read on this device; Send waits for them
  const readRound = useRef(0); // goes up when the user stops the reading: what was still being read is then dropped
  const [guard, setGuard] = useState<{ msg: Finding[]; doc: Finding[]; /** the documents with findings */ from?: AttachedDoc[] }>();
  // S1c: the "what the provider will see" preview of a message to a Shielded model, and the "always hide" list
  const [shPrev, setShPrev] = useState(false);
  const [stockAsk, setStockAsk] = useState<StockHit[]>(); // K1-fix: "Check stock tokens with keldrin?" before sending
  const [stockBusy, setStockBusy] = useState<string>(); // symbols being checked right now
  // K1-fix: the last question named a stock and went without keldrin's record: a button under the answer offers it
  const againHits = useMemo(() => {
    const q = chat.messages.at(-2), a = chat.messages.at(-1);
    if (streaming || !q || q.role !== 'user' || a?.role !== 'assistant' || a.alt || a.shielded || !q.content) return [];
    return missingRecords(matchStocks(q.content, keptStockList()), docsOf(q), false);
  }, [chat.messages, streaming]);
  const [always, setAlways] = useState<string[]>([]);
  // S1-ux: does this device hold an invite for Shielded (read again when a sheet closes: Settings may have changed it)
  const [invited, setInvited] = useState(false);
  useEffect(() => { if (!sheet && cfg?.shielded) void inviteState().then((v) => setInvited(!!v && v.ticketKey === cfg.shielded?.ticketKey)).catch(() => {}); }, [sheet, cfg?.shielded?.ticketKey]);
  // S1-ux: a Shielded message sent without the full preview: one line with what was hidden, and the text as sent on View
  const [shSent, setShSent] = useState<{ line: string; text: string; open?: boolean }>();
  useEffect(() => { if (shModels.length) void hideList().then(setAlways).catch(() => {}); }, [shModels.length > 0]);
  useEffect(() => { setShPrev(false); setShSent(undefined); }, [chat.id, chat.model]);
  const [compare, setCompare] = useState(false);
  // U-websearch: on for the next message only, because each one costs extra and sends words out of the enclave.
  const [web, setWeb] = useState(false), [webElse, setWebElse] = useState(false);
  // P3e: the other models are checked in this browser when the user looks at them (picker, Compare), at most once per
  // check lifetime; until then the picker shows r0's server check for them.
  const restAt = useRef(0);
  const [restBusy, setRestBusy] = useState(false);
  const checkRest = () => {
    if (!cfg || Date.now() - restAt.current < CHECK_MAX_AGE_MS) return;
    restAt.current = Date.now();
    setRestBusy(true);
    // Rows that could not be reached (relay busy, offline) are checked again when the list is opened next.
    void verifyAll(cfg, checkRows(models), note1, chat.model).then((n) => { if (n) restAt.current = 0; }).finally(() => setRestBusy(false));
  };
  const sameCount = (m: (typeof models)[number]) => models.filter((x) => sameModelKey(x) === sameModelKey(m)).length;
  // U-badge: "Re-verify now" in the sheet of a listed model; the chat's own model also updates the header.
  const [rowBusy, setRowBusy] = useState('');
  const recheckRow = (id: string) => {
    if (id === chat.model) { void doVerify(true); }
    setRowBusy(id);
    void verifyModel(cfg, id, id !== chat.model).then((x) => note1(id, x)).catch(() => {}).finally(() => setRowBusy((b) => (b === id ? '' : b)));
  };
  const [compareWith, setCompareWith] = useState<string>();
  const cmpOpts = compareOptions(models, (id) => pickable(vmap[id]), chat.model);
  const cmpAny = cmpOpts.length > 0 || compareOptions(models, () => true, chat.model).length > 0; // P3e: checked on click
  // SA-shieldcmp: Compare is for two Verified models. A Compare left on from a Verified chat does nothing in a Shielded
  // one (the button is hidden there), on every path: Send, Regenerate (also its shortcut), Ask again, Think longer.
  const shChat = isShielded(cfg, chat.model);
  const cmpOn = compare && !shChat;
  const cmpModel = cmpOn ? compareTarget(cmpOpts, compareWith) : undefined;
  // Compare is on but no second model has passed its check yet: the message is held, not sent to one model only.
  const [held, setHeld] = useState<{ go: 'send'; force: boolean } | { go: 'again' } | { go: 'longer' }>();
  useEffect(() => {
    if (!held) return;
    if (!cmpOn) setHeld(undefined); // turned off (or a Shielded model picked) while waiting: the text stays in the box, nothing is sent
    else if (cmpModel) { setHeld(undefined); if (held.go === 'send') void send(held.force); else if (held.go === 'longer') void thinkLonger(); else void regenerate(); }
    else if (!restBusy) { setHeld(undefined); setAnnounce('No other verified model right now, so nothing was sent. Turn Compare off to ask one model.'); }
  }, [held, cmpOn, cmpModel, restBusy]);
  /** True when a send has to wait for the second model (and is now held). */
  const holdForCompare = (h: NonNullable<typeof held>) => {
    if (!cmpOn || cmpModel) return false;
    checkRest(); setHeld(h); setAnnounce('Checking the second model. Your message is sent when it has passed.');
    return true;
  };
  const [quick, setQuick] = useState(quickOn());
  const canQuick = !!curModel && !!effortFor(curModel, true);
  // U-speed2: short thinking is this model's default; "Think longer" asks for the model's own thinking for one message.
  const shortHere = shortByDefault(curModel); // read on every draw: the Settings sheet may have changed it
  const [longer, setLonger] = useState(false);
  useEffect(() => setLonger(false), [chat.id]); // for one message in this chat, not the next chat opened
  const webAny = models.some((m) => m.webSearch);
  const webOn = web && !cmpOn && !!curModel?.webSearch;
  // The same open weights at a provider with web search come first, then the cheapest model that has it. Its enclave is
  // checked when the user asks for web search (the picker checks only one provider per model).
  const webCand = webTarget(models, chat.model);
  const [webBusy, setWebBusy] = useState(false);
  const checkWeb = () => {
    if (!cfg || !webCand || pickable(vmap[webCand.id])) return;
    setWebBusy(true);
    void verifyModel(cfg, webCand.id).then((x) => note1(webCand.id, x)).catch(() => {}).finally(() => setWebBusy(false));
  };
  useEffect(() => { setWeb(false); setWebElse(false); }, [chat.id]);
  // NIGHT-1e: pictures given while the model cannot read images wait (not attached) for a one-tap switch to one that can.
  const [heldPics, setHeldPics] = useState<File[]>([]);
  const [imgElseOff, setImgElseOff] = useState(false);
  const imgCand = imageTarget(models, chat.model, vmap, last);
  const [imgBusy, setImgBusy] = useState(false);
  const checkImg = (to = imgCand) => {
    if (!cfg || !to || pickable(vmap[to.id])) return;
    setImgBusy(true);
    void verifyModel(cfg, to.id).then((x) => note1(to.id, x)).catch(() => {}).finally(() => setImgBusy(false));
  };
  useEffect(() => { setHeldPics([]); setImgElseOff(false); }, [chat.id]);
  useEffect(() => { if (heldPics.length && curModel?.images) { const f = heldPics; setHeldPics([]); void attachAll(f); } }, [heldPics, curModel?.id]);
  const imgElse = !shChat && !curModel?.images && !imgElseOff && (heldPics.length > 0 || imgs.length > 0);
  useEffect(() => { if (imgElse) checkImg(); }, [imgElse, imgCand?.id]);
  const allNames = [...models, ...shModels].map((m) => m.name);
  const modelName = (id?: string) => (models.find((m) => m.id === id) ?? shModels.find((m) => m.id === id))?.name ?? id ?? '';
  const [dragging, setDragging] = useState(false);
  const [note, setNote] = useState('');
  // FIX-previewlink: after an owner preview link was taken (here or in another tab), one line says what swaps use now
  const [pvNote, setPvNote] = useState(() => previewNote(cfg));
  const openLastReceipt = (r: LastReceipt) => { setReceipt(r.msg.receipt); setReceiptNonce(r.msg.verify?.nonce); setReceiptMsg(r.msg); setSheet('receipt'); };
  useEffect(() => onCopyFailed(() => setNote(COPY_BLOCKED)), []); // NIGHT-1m: a Copy tap that could not copy says so
  useEffect(() => onClipResult((r) => { if (r === 'failed') setNote('Could not clear the clipboard: this browser does not let a page write to it without a click. Clear it yourself if the copied text was sensitive.'); }), []);
  const voice = useVoice((text) => { setDraft((d) => (d.trim() ? d.replace(/\s*$/, ' ') : '') + text); setUntyped(true); /* SEC-swapsrc S4: dictated text is not typed */ setGuard(undefined); requestAnimationFrame(() => box.current?.focus()); setAnnounce('Transcribed: ' + text); }, setNote);
  const [announce, setAnnounce] = useState('');
  const [booted, setBooted] = useState(false);
  const [freeRefused, setFreeRefused] = useState<false | 'address' | 'all'>(false); // SA-sharedip; FREE-day: and why
  // NIGHT-1c: today's free claim was sent (or about to be) but no answer came (no connection): not "out of credits".
  const [freeWait, setFreeWait] = useState(false);
  const [doubtWait, setDoubtWait] = useState(false); // NIGHT-1d: credits of a failed request wait to be asked about
  const settleRef = useRef<() => Promise<void>>(async () => {});
  const freeWaitRef = useRef(false); freeWaitRef.current = freeWait;
  const [panicArmed, setPanicArmed] = useState(false); // startup (sweep + free-credit claim) finished
  const drawerRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useSwipeClose(drawerRef, drawer && isPhone(), () => setDrawer(false), 'left'); // U-dismiss: swipe the side menu away on phones
  const mobileDrawer = drawer && isPhone();
  useFocusTrap(drawerRef, mobileDrawer);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(''), 3500); return () => clearTimeout(t); }, [note]);
  const abort = useRef<AbortController | undefined>(undefined);
  const box = useRef<HTMLTextAreaElement>(null);
  const tf = useTextField();
  const searchBox = useRef<HTMLInputElement>(null);
  const startup = useRef<Promise<void>>(Promise.resolve()); // sweep + today's free-credit claim; a first message waits for it
  const [editing, setEditing] = useState<number | undefined>(undefined);
  const shOn = shModels.some((m) => m.id === chat.model); // S1c: a Shielded model is picked (no enclave to check)
  // APP-words: the new-chat line shows what pays for the picked model: Verified credits do not pay for Shielded messages
  const [trialN, setTrialN] = useState<number>();
  useEffect(() => { if (shOn) void loadShieldWords(); }, [shOn]); // REVIEW-B: the name lists, before the first preview
  useEffect(() => { setTrialN(undefined); if (shOn && cfg && inTrial(cfg, chat.model)) void trialCount(cfg).then(setTrialN).catch(() => {}); }, [shOn, chat.model, chat.messages.length, sheet]);
  const model = models.find((m) => m.id === chat.model) ?? shModels.find((m) => m.id === chat.model) ?? models[0];

  const refresh = async () => { setList(await chats.index()); setBal(await credits.spendable(cfg)); };
  useEffect(() => {
    const claimToday = async () => { const n = await credits.claimFree(cfg, cfg.freeCreditsPerDay); localStorage.setItem('r0-free-' + new Date().toISOString().slice(0, 10), '1'); return n; };
    startup.current = (async () => {
      const n = await chats.sweep();
      if (n) setNote(`${n} disappearing chat${n > 1 ? 's' : ''} deleted.`);
      await refresh();
      loadPersonas().catch(() => {}); void loadMemCount();
      loadSpeeds().then(setSpeeds).catch(() => {});
      const day = new Date().toISOString().slice(0, 10);
      if (((await credits.balance(cfg)) === 0 || await credits.freeOpen()) && !localStorage.getItem('r0-free-' + day) && !localStorage.getItem(FREE_REFUSED + day)) {
        // SA-sharedip: refused (429) means this network address had today's free credits, maybe through another
        // device on a shared address; remembered for the day so the notice can say so and reloads do not ask again.
        try { await claimToday(); setBal(await credits.spendable(cfg)); } catch (e: any) { if (e?.status === 429) { const k = credits.refusalKind(e); credits.setFreeRefused(k === 'all' ? 'all' : true); setFreeRefused(k); } else setFreeWait(await credits.freeOpen().catch(() => false)); /* no answer: settle() asks again */ }
      } else if (localStorage.getItem(FREE_REFUSED + day)) setFreeRefused(credits.freeRefusedKind() || 'address');
    })().catch(() => {}).finally(() => setBooted(true));
    // P3e: only the current model's row is checked at start; the others when the picker or Compare is opened (checkRest).
    verifyAll(cfg, [checkRows(models).find((g) => g.includes(chat.model)) ?? [chat.model]], note1, chat.model);
    // Revocation watch: re-judge kept evidence once a day, a little after start so it never delays the first message.
    const rw = setTimeout(() => recheckDue(cfg).then((s) => { const n = revokedCount(s); if (n) setNote(`${n} earlier check${n > 1 ? 's' : ''} no longer pass${n > 1 ? '' : 'es'}: see the answer's checks or the status page.`); }).catch(() => {}), 30_000);
    // U-refund, U-payresume: credits of a request that never arrived come back; an interrupted purchase is finished.
    const settle = async () => {
      const bought = await credits.resumeBuy(cfg).catch((e) => { if (e.dropped) setNote(`An earlier purchase of credits did not go through, and nothing was paid for it (${e.message}).`); return undefined; }), n = await credits.checkDoubt(cfg).catch(() => 0);
      if (cfg.shielded?.creditKey) { await credits.shielded.resumeBuy(cfg).catch(() => undefined); await credits.shielded.checkDoubt(cfg).catch(() => 0); } // S1f
      if (cfg.main2?.key) { await credits.mainnet.resumeBuy(cfg).catch(() => undefined); await credits.mainnet.checkDoubt(cfg).catch(() => 0); } // MAIN2-c
      if (trialOpen(cfg)) await claimTrial(cfg).catch(() => 0); // S1-trial: today's free Shielded messages, asked for at start, not next to a message
      const free = await credits.freeOpen() ? await claimToday().catch(() => 0) : 0; // U-freeclaim: the answer to a claim was lost
      setFreeWait(await credits.freeOpen().catch(() => false));
      setDoubtWait(await credits.doubtOpen().catch(() => false));
      if (!bought && !n && !free) return;
      await refresh();
      setNote(free && !bought ? `Your ${free} free credits for today are here.` : bought ? `Your interrupted purchase is complete: ${bought.credits} credits added.` : `${n} credit${n > 1 ? 's' : ''} returned: they had not been used.`);
    };
    settleRef.current = settle;
    void startup.current.then(settle).catch(() => {});
    const online = () => { void settle().catch(() => {}); };
    addEventListener('online', online);
    // U-expireopen: the open chat closes at once when a phone wakes the tab, not up to a minute later, and also when
    // another tab already deleted it (then this tab's sweep finds nothing to delete).
    const expireOpen = async () => {
      setUnsaved((l) => (l.some(expired) ? l.filter((u) => !expired(u)) : l));
      const n = await chats.sweep();
      const over = (c: chats.Chat) => !!c.expiresAt && Date.parse(c.expiresAt) <= Date.now();
      if (n || listRef.current.some((i) => i.expiresAt && Date.parse(i.expiresAt) <= Date.now())) await refresh();
      setChat((c) => (over(c) ? chats.newChat(c.model) : c));
    };
    const t = setInterval(() => { void settle().catch(() => {}); void expireOpen().catch(() => {}); }, 60_000);
    const back = () => { if (document.visibilityState === 'visible') void expireOpen().catch(() => {}); };
    document.addEventListener('visibilitychange', back); addEventListener('pageshow', back);
    return () => { clearInterval(t); clearTimeout(rw); removeEventListener('online', online); document.removeEventListener('visibilitychange', back); removeEventListener('pageshow', back); };
  }, []);
  // NIGHT-1c: a lost free claim is asked for again every 10 s (not only each minute or on the 'online' event, which a
  // weak connection that never went offline does not fire). NIGHT-1d: so are the credits of a request that failed
  // without knowing whether r0 got it (asked about from 15 s after the failure).
  useEffect(() => { if (!freeWait && !doubtWait) return; const t = setInterval(() => { void settleRef.current().catch(() => {}); }, 10_000); return () => clearInterval(t); }, [freeWait, doubtWait]);
  // Encrypted sync (if turned on): after local changes (debounced), every 2 minutes and when the tab comes back.
  const syncTimer = useRef<any>(undefined);
  const streamingRef = useRef(false);
  streamingRef.current = streaming;
  useEffect(() => (streaming ? keepAwake() : undefined), [streaming]);
  // NIGHT-1v: an answer that ends while r0 is in the background gives a notice (if turned on in Settings)
  const wasStreaming = useRef(false);
  // NIGHT-49a: the Stop button goes away when the answer ends; when it had the focus, the focus fell to the page and a
  // screen reader started again from the top. It now moves to the new answer's heading (the box keeps it if it had it).
  const answerFocus = () => requestAnimationFrame(() => { if (focusLost()) [...document.querySelectorAll<HTMLElement>('.msgs .msg > h2')].at(-1)?.focus({ preventScroll: true }); });
  useEffect(() => { if (wasStreaming.current && !streaming) { const last = chatRef.current?.messages.at(-1); const ok = !!last && last.role === 'assistant' && !last.error; void answerEnded(ok); answerFocus(); setAnnounce(endedText(last as any, modelName, last?.role === 'assistant' && !last.error ? (last.shielded ? 'Shielded: the provider reads the text' : stateLabel(last.verify).text) : undefined)); } wasStreaming.current = streaming; }, [streaming]); // NIGHT-1t: the phone's screen stays on while an answer comes in
  const chatRef = useRef(chat);
  chatRef.current = chat;
  /** SA-upgrade: the chat being opened from the list (its records are read and decrypted first). While it is, the
   *  old chat is still shown: a message sent then went into the chat the user had just left, and a slower first
   *  click could finish after a later one. The ref is set at once (Enter can come before the next render). */
  const [opening, setOpening] = useState('');
  const openingRef = useRef('');
  const openSeq = useRef(0);
  // U-speed: the open chat's check is renewed before it runs out, so a message does not wait for a full new check.
  // REVIEW-D: the enclave relay is checked when the app opens and then on a fixed clock, never because of a message
  useEffect(() => startRelayClock(cfg), [cfg]);
  useEffect(() => keepWarm({
    model: () => (isShielded(cfg, modelNow.current) ? undefined : modelNow.current),
    renew: (m) => renewCheck(cfg, m),
    done: (m, x) => { setV(m, x as Verified); note1(m, x as Verified); },
    hold: () => streamingRef.current || strictMode(),
  }), [cfg]);
  // U-reopen: after a reload (or when the phone closed the tab in the background) the same chat is open again. Only its
  // random id is kept, for this tab only (sessionStorage; the panic wipe clears it); never for an incognito chat.
  const reopening = useRef(!!openChat());
  useEffect(() => {
    if (!reopening.current) return;
    const first = chat.id;
    void chats.load(openChat()).catch(() => undefined).then((c) => {
      reopening.current = false;
      const gone = !c || (!!c.expiresAt && Date.parse(c.expiresAt) <= Date.now()); // a disappearing chat whose time is over is not shown again
      if (!gone && chatRef.current.id === first && !chatRef.current.messages.length && !chatRef.current.incognito && !streamingRef.current) setChat(c!);
      else rememberChat(chatRef.current);
    });
  }, []);
  useLayoutEffect(() => { if (!reopening.current) rememberChat(chat); }, [chat.id, chat.incognito, chat.messages.length > 0]);
  const syncNow = async () => {
    if (streamingRef.current) { kickSync(); return; } // never swap data under an answer being written
    const r = await sync.run(cfg).catch((e) => { if (e.message === sync.WAITS) kickSync(); return undefined; }); // another tab is answering
    if (r) await showSynced(r);
  };
  /** After a round (automatic, or from Settings): the list, and the open chat if another device changed it. */
  const showSynced = async (r: sync.SyncRound) => {
    if (!r.applied && !r.kept) return;
    await refresh(); await loadPersonas(); void loadMemCount();
    if (r.kept) setNote(`${r.kept.length === 1 ? 'A chat was' : `${r.kept.length} chats were`} continued on two devices. Both versions are kept: look for "(other copy)".`);
    const cur = chatRef.current;
    if (cur.incognito || !cur.messages.length) return;
    const fresh = await chats.load(cur.id).catch(() => undefined);
    // the open chat was changed on another device: show the newer copy; deleted there: start a new chat here
    if (fresh && chats.hasMore(fresh.messages, cur.messages)) setEditing(undefined); // the edited message is not the last one any more; its text stays in the box
    setChat((c) => (c.id !== cur.id || streamingRef.current ? c : fresh ? (fresh.updatedAt > c.updatedAt ? fresh : c) : (r.deletedNames.includes('chat:' + c.id) ? chats.newChat(c.model) : c)));
  };
  // U-twotabs: the same chat may be open in another tab. When this tab comes to the front, show what is stored now.
  const listRef = useRef(list);
  listRef.current = list;
  /** Shows the stored copy when another tab changed this chat. Returns what happened, or undefined when this copy is current. */
  const adoptStored = async (cur: chats.Chat): Promise<'newer' | 'gone' | undefined> => {
    const x = await chats.changedElsewhere(cur, listRef.current.some((i) => i.id === cur.id));
    if (!x) return undefined;
    setEditing(undefined); // an edit started on the older copy would replace the wrong message; the typed text stays in the box
    if (x === 'gone') { setChat((c) => (c.id === cur.id ? chats.newChat(c.model) : c)); await refresh(); return 'gone'; }
    setChat((c) => (c.id === cur.id ? x : c));
    await refresh();
    return 'newer';
  };
  useEffect(() => {
    let busy = false;
    const look = async () => {
      if (busy || document.visibilityState !== 'visible' || streamingRef.current || !vault.isUnlocked()) return;
      busy = true;
      try { if (!(await adoptStored(chatRef.current))) setList(await chats.index()); } catch { /* locked meanwhile */ } finally { busy = false; }
    };
    addEventListener('focus', look); document.addEventListener('visibilitychange', look);
    return () => { removeEventListener('focus', look); document.removeEventListener('visibilitychange', look); };
  }, []);
  /** Before anything is added to a stored chat: false (with a note) when another tab is ahead of this one. */
  const storing = useRef<Promise<unknown> | undefined>(undefined);
  const inStep = async (): Promise<boolean> => {
    if (chat.incognito || !chat.messages.length) return true;
    await storing.current; // U-tooquick: this tab's own last answer is on screen a moment before it is stored
    if (await chats.answeredElsewhere(chat.id)) { setNote('This chat is being answered in another tab. Wait for that answer, then send again.'); return false; }
    const x = await adoptStored(chat);
    if (x) setNote(x === 'gone' ? 'This chat was deleted in another tab, so nothing was sent.' : 'This chat was continued in another tab. The newer messages are shown now; nothing was sent yet.');
    return !x;
  };
  const kickSync = () => { clearTimeout(syncTimer.current); syncTimer.current = setTimeout(syncNow, 4000); };
  useEffect(() => { kickSync(); }, [list]);
  useEffect(() => {
    const t = setInterval(syncNow, 120_000);
    const vis = () => { if (document.visibilityState === 'visible') kickSync(); };
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); clearTimeout(syncTimer.current); document.removeEventListener('visibilitychange', vis); };
  }, []);
  // Browsers without field-sizing (Safari before 26.2, older Firefox) kept a long message in a one-line box.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || CSS.supports('field-sizing', 'content')) return;
    el.style.height = 'auto';
    if (draft) el.style.height = `${el.scrollHeight + 2}px`; // + borders; CSS min/max-height still apply
  }, [draft]);
  const follow = useFollow(chat.messages, chat.id);
  const found = useFound(chat, follow.ref, follow.toPlace);
  // U-midanswer: the answer being written belongs to one chat, which need not be the one on screen.
  const live = useRef<{ id: string; messages: chats.Msg[]; incognito?: boolean } | undefined>(undefined);
  const answeringHere = streaming && live.current?.id === chat.id;
  useEffect(() => { if (live.current?.incognito && live.current.id !== chat.id) abort.current?.abort(); }, [chat.id]); // an incognito chat is gone once left
  useEffect(() => () => abort.current?.abort(), []); // locked or erased: stop
  // U-draft: restore the unsent text once, then keep it up to date (encrypted; not for incognito or disappearing chats).
  const draftReady = useRef(false);
  const privateDraft = useRef(false);
  privateDraft.current = draftIsPrivate(privateDraft.current, draft, chat);
  const keep = privateDraft.current ? '' : draftToKeep(draft, chat, editing !== undefined);
  const kept = useRef('');
  const flushDraft = useRef((): Promise<void> => Promise.resolve());
  const writing = useRef<Promise<void>>(Promise.resolve());
  // NIGHT-51a: a sent message's draft is removed only once the question is stored, so a page closed at that moment
  // still has one of the two.
  const askedFirst = useRef<{ id: string; stored: Promise<unknown> } | undefined>(undefined);
  const asked = useRef(() => {});
  flushDraft.current = () => {
    if (draftReady.current && kept.current !== keep) {
      const k = keep; kept.current = k;
      const hold = !k ? askedFirst.current?.stored : undefined;
      writing.current = Promise.all([writing.current, hold]).then(() => keepDraft(k)).catch(() => {});
    }
    return writing.current;
  };
  useEffect(() => {
    loadDraft().then((t) => { kept.current = t; if (t) setDraft((d) => d || t); }).catch(() => {}).finally(() => { draftReady.current = true; flushDraft.current(); /* text typed while the stored one was read */ });
    const vis = () => { if (document.visibilityState === 'hidden') flushDraft.current(); };
    document.addEventListener('visibilitychange', vis);
    return () => document.removeEventListener('visibilitychange', vis);
  }, []);
  // NIGHT-1u: "Share → r0": the shared text goes into the message box (after any kept draft) and the files are attached
  // once the model list is there (whether the model reads pictures decides where they go). Nothing is sent by itself.
  const [incoming, setIncoming] = useState<Shared>(); const [shareWaited, setShareWaited] = useState(false);
  useEffect(() => { void sharedNow().then((s) => { if (s === 'lost') setNote(SHARE_LOST); else if (s) { setIncoming(s); setTimeout(() => setShareWaited(true), 8000); } }); }, []);
  useEffect(() => {
    if (!incoming || (!models.length && !shareWaited) || !draftReady.current) return;
    const s = incoming; setIncoming(undefined);
    const t = sharedText(s);
    if (t) { setDraft((d) => (d.trim() ? d.replace(/\s*$/, '\n\n') : '') + t); setUntyped(true); /* SEC-swapsrc: shared text is not the user's own words */ }
    if (s.files.length) void attachAll(s.files);
    setAnnounce(`Shared into r0: ${[t && 'text', s.files.length && `${s.files.length} file${s.files.length > 1 ? 's' : ''}`].filter(Boolean).join(' and ')}. Nothing is sent until you send it.`);
    requestAnimationFrame(() => box.current?.focus());
  }, [incoming, models.length, shareWaited]);
  useEffect(() => {
    if (!keep) { void flushDraft.current(); return; } // sent, cleared or now incognito: gone at once
    const t = setTimeout(() => flushDraft.current(), 500);
    return () => clearTimeout(t);
  }, [keep]);
  useEffect(() => { doVerify(false); }, [chat.model]);
  // U-editswitch: an edit belongs to the chat it was started in; in another chat it would replace that chat's last message.
  const editChat = useRef('');
  useLayoutEffect(() => { if (editing !== undefined && editChat.current !== chat.id) { cancelEdit(); setGuard(undefined); } }, [chat.id]);
  // U-gonemodel: a chat whose model is not offered any more continues with another one, and says so.
  const [moved, setMoved] = useState<{ chat: string; from: string; to: string }>();
  useEffect(() => {
    if (streaming || !models.length || models.some((m) => m.id === chat.model) || shModels.some((m) => m.id === chat.model)) return;
    if (waitsForShielded(chat, shModels.length)) { // SA-shieldrefresh: read the lists again soon instead of moving the chat
      const t = setInterval(() => { if (document.visibilityState === 'visible') void refreshModels().then((c) => { if (c) onCfg(c); }).catch(() => {}); }, SHIELDED_RETRY_MS);
      return () => clearInterval(t);
    }
    const to = replacementFor(models, chat.model)!;
    if (chat.messages.length) setMoved({ chat: chat.id, from: chat.model, to: to.id });
    setChat((c) => (c.id === chat.id ? { ...c, model: to.id } : c));
  }, [chat.id, chat.model, streaming, [...models, ...shModels].map((m) => m.id).join('\n')]); // also when a fresh list drops the model
  // U-fulldisk: chats whose last messages could not be written to the vault; kept in this tab until they can be.
  const [unsaved, setUnsaved] = useState<{ chat: chats.Chat; stored: boolean; why: string }[]>([]);
  const expired = (u: { chat: chats.Chat }) => !!u.chat.ttl && Date.parse(chats.expiryOf(u.chat.createdAt, u.chat.ttl)) <= Date.now();
  const unsavedRef = useRef(unsaved);
  unsavedRef.current = unsaved;
  useEffect(() => {
    if (!unsaved.length) return;
    const f = (e: BeforeUnloadEvent) => { if (vault.isUnlocked()) e.preventDefault(); }; // never holds up a panic wipe
    addEventListener('beforeunload', f);
    return () => removeEventListener('beforeunload', f);
  }, [unsaved.length > 0]);
  useEffect(() => { // renaming, pins, folders and the like on a full disk: say why nothing changed
    const f = (e: PromiseRejectionEvent) => {
      if (e.reason instanceof vault.StorageFull) { e.preventDefault(); setNote(`Not saved. ${e.reason.message} Delete old chats or free some space.`); }
      // SA-staletab: a part that loads on demand failed with nobody to catch it: say why and how to fix it
      else if (isLoadError(e.reason)) { e.preventDefault(); void whyNotLoaded().then((w) => setNote(w === 'updated' ? STALE_UPDATED : STALE_OFFLINE)); }
    };
    addEventListener('unhandledrejection', f);
    return () => removeEventListener('unhandledrejection', f);
  }, []);
  async function saveAgain() {
    let ok = true;
    for (const u of unsavedRef.current) {
      const c = u.chat;
      try {
        // a chat deleted meanwhile is not brought back (saveAnswer writes only into a stored one)
        if (u.stored) await chats.saveAnswer(c.id, c.messages, c.model); else await chats.save({ ...c });
        setUnsaved((l) => l.filter((x) => x !== u));
      } catch (e: any) { setNote(`Still not saved. ${e?.message ?? e}`); ok = false; break; }
    }
    if (ok) setNote('Saved on this device.');
    await refresh();
  }
  // U-regenkeep: why a new try brought nothing (the earlier answer is back on screen).
  const [noNew, setNoNew] = useState<{ chat: string; error?: string; edit: boolean }>();
  // U-picker: the same model at another provider passed a better check than the one this chat uses (for example this
  // one failed its check here): use that one. Never while answering; the receipt and the sheet name the provider.
  useEffect(() => {
    if (streaming || web || shOn) return; // web search needs the provider the user just picked
    const b = betterSibling(models, chat.model, vmap, last);
    if (b) setChat((c) => (c.model === chat.model ? { ...c, model: b.id } : c));
  }, [vmap, chat.model, streaming, web]);

  async function doVerify(force: boolean) {
    const id = chat.model;
    if (isShielded(cfg, id)) return; // S1c: nothing to check in hardware
    setBusyOf((b) => [...b, id]);
    try { const x = await verifyModel(cfg, id, force); setV(id, x); note1(id, x); } finally { setBusyOf((b) => { const i = b.indexOf(id); return i < 0 ? b : b.filter((_, k) => k !== i); }); }
  }

  // U-offline: say it while it is so; a message is not tried, its text stays in the box. Back online, the model is checked again.
  const [offline, setOffline] = useState(false);
  const again = useRef(() => {});
  again.current = () => { if (!v || v.unreached) void doVerify(true); };
  useEffect(() => {
    let t: any;
    // The browser's event can come a moment before the connection is really gone: look again a few times.
    const look = (waits = [1000, 4000, 15000]) => { clearTimeout(t); void offlineNow().then((no) => { setOffline(no); if (!no && !navigator.onLine && waits.length) t = setTimeout(() => look(waits.slice(1)), waits[0]); }); };
    const gone = () => look();
    const on = () => { clearTimeout(t); setOffline(false); again.current(); };
    look();
    addEventListener('offline', gone); addEventListener('online', on);
    return () => { clearTimeout(t); removeEventListener('offline', gone); removeEventListener('online', on); };
  }, []);
  const asking = useRef(false);
  /** True when there is no connection (and says so). Nothing is awaited while the browser says it is online. */
  const heldOffline = async (note: string): Promise<boolean> => {
    if (asking.current) return true; // a second press while the first one is looked up
    asking.current = true;
    try { const no = await offlineNow(); setOffline(no); if (no) { setNote(note); setAnnounce(note); } return no; } finally { asking.current = false; }
  };
  const starting = useRef(false); // a second press while the stored copy is looked up does nothing
  /** Looks at the stored copy first (inStep). The button changes at once, as for the answer that follows. */
  const begin = async (): Promise<boolean> => {
    if (chat.incognito || !chat.messages.length) return true;
    const stop = (abort.current = new AbortController()); // Stop works from the first moment
    starting.current = true; setStreaming(true);
    let ok = false;
    try { ok = await inStep(); if (ok && stop.signal.aborted) { ok = false; setNote('Stopped. Nothing was sent.'); } } finally { starting.current = false; if (!ok) setStreaming(false); }
    return ok;
  };
  async function send(force = false, stock?: 'check' | 'skip') {
    const text = draft.trim();
    if ((!text && !docs.length && !imgs.length) || streaming || stockBusy || openingRef.current) return;
    if (reading.length) { setNote(`Still reading ${nameList(reading)}. Send the message when it is attached.`); return; }
    // W-trade-chat: a typed order opens its filled quote card instead of going to the model; a half order waits for
    // the one missing part in the chip above the box. Pasted or spoken text and messages with files never do.
    if (!force && !untyped && !docs.length && !imgs.length && cfg && mayBeOrder(text)) {
      const o = await readOrder(text, !!cfg.tradeMainnet).catch(() => undefined);
      if (o?.kind === 'order') { setSwapIntent(o.intent); setSwapNote(o.note); setSheet('swap'); setAnnounce('Quote card opened. Nothing was sent to the model.'); return; }
      if (o?.kind === 'ask' || o?.kind === 'pick') { setAnnounce(o.question); setNote(`${o.question} Answer it above the message box. Nothing was sent to the model.`); return; }
    }
    if (!navigator.onLine && await heldOffline(OFFLINE_NOTE)) return;
    if (isShielded(cfg, chat.model)) {
      if (imgs.length) { setNote('Shielded models do not take pictures, so nothing was sent. Remove the pictures or pick a Verified model.'); return; }
      // S1-ux: without an invite only free-trial models answer: said before any preview, the text stays
      if (!invited && !inTrial(cfg, chat.model)) { setNote(trialOpen(cfg) ? `${model?.name ?? 'This model'} is invite only. Switch to a model marked "Free trial" (above the message box), or add an invite code in Settings, under Shielded. Nothing was sent.` : NO_INVITE); return; }
      // S1c, S1-ux: the preview opens for the first Shielded message of a chat, for anything new or sensitive, and
      // always with the setting on; otherwise the message goes at once and one line says what was hidden
      setShSent(undefined);
      // REVIEW-B: the name lists (loaded once, when a Shielded model is picked); without them the preview always opens
      const lists = await loadShieldWords();
      if (!force) {
        const hide = await hideList().catch(() => [] as string[]); setAlways(hide);
        const n = needsPreview(chat.shield, [text, ...docs.filter((d) => !d.wallet).map((d) => d.text), chat.persona?.prompt ?? ''], hide, alwaysPreview());
        if (n.show || !lists || !policyAccepted()) { setGuard(undefined); setShPrev(true); setAnnounce('Check what the provider will see, then send.'); return; }
        setShSent({ line: n.line, text: shieldPreview(text, chat.shield ?? { entries: [] }, hide).text });
      }
      setShPrev(false);
    }
    if (!force && guardEnabled()) {
      // Local check only: nothing leaves the device until the user picks an option.
      const msg = scan(draft), hits = docs.filter((d) => !d.wallet).map((d) => ({ d, f: scan(d.text) })).filter((x) => x.f.length), inDoc = hits.flatMap((x) => x.f);
      if (msg.length || inDoc.length) { setGuard({ msg, doc: inDoc, from: hits.map((x) => x.d) }); setAnnounce('Warning: this message looks like it contains ' + describeFindings([...msg, ...inDoc])); return; }
    }
    setGuard(undefined);
    const shielded = isShielded(cfg, chat.model);
    let sendDocs = docs;
    setStockAsk(undefined);
    // K1-fix: a message that names a stock token goes with keldrin's record, or the user is asked once. Not for
    // Shielded models (the record would go to an outside provider). Only the token address leaves, through the relay.
    if (!shielded && stock !== 'skip' && !starting.current) {
      const need = missingRecords(matchStocks(text, keptStockList()), docs, true);
      const mode = stockMode();
      if (need.length && stock !== 'check' && mode === 'ask') { setStockAsk(need); setAnnounce(`Your message names ${nameList(need.map((h) => h.symbol))}. Check with keldrin before sending?`); return; }
      if (need.length && (stock === 'check' || mode === 'always')) {
        setStockBusy(nameList(need.map((h) => h.symbol)));
        const r = await fetchRecords(cfg, need).finally(() => setStockBusy(undefined));
        if (r.failed.length) setNote(`keldrin gave no record for ${nameList(r.failed.map((f) => f.symbol))} (${r.failed[0].why.replace(/[.\s]*$/, '')}), so the message went without it.`);
        const own = docs.filter((d) => !d.wallet);
        if (r.docs.length && own.length + r.docs.length <= MAX_DOCS) { sendDocs = [...own, ...r.docs.map((x) => attached({ name: x.name, text: x.text, truncated: false, wallet: x.summary }))]; setDocs(sendDocs); }
      }
    }
    if (holdForCompare({ go: 'send', force: true })) return;
    if (starting.current || !(await begin())) return;
    // U-r0guide: the first message asks about $R0 and no persona was chosen: the r0 guide answers (decided here)
    const guide = shielded ? undefined : autoGuide(text, chat.persona, !chat.messages.some((m) => m.role === 'user'), liveModels);
    if (guide) { setChat((x) => (x.id === chat.id ? { ...x, persona: guide } : x)); setAnnounce('The r0 guide persona answers this chat. You can turn it off above the answer.'); }
    let c = withUserMessage(guide ? { ...chat, persona: guide } : chat, text, sendDocs, editing, imgs, longer && shortHere);
    setLonger(false); // for one message only
    // U-memory: a chat's notes are picked on this device from its first question (again when that one is edited)
    if (c.messages.filter((m) => m.role === 'user').length === 1 && !c.memoryOff && memory.usable(c) && !shielded) { // U-shieldmemory: none for Shielded models
      const folder = chat.startIn?.id ?? list.find((l) => l.id === chat.id)?.folder;
      const picked = memory.chosen(c, text, folder, memHeld.current);
      if (JSON.stringify(picked) !== JSON.stringify(chat.memory)) {
        c = { ...c, memory: picked };
        setChat((x) => (x.id === c.id ? { ...x, memory: picked } : x));
        if (!c.incognito && list.some((l) => l.id === c.id)) void chats.setMemory(c.id, picked).catch(() => {}); // an edited first question of a stored chat
      }
    }
    const isNew = editing === undefined; // an edit or a new try replaces the stored answer only once there is another
    const back = isNew ? undefined : { messages: chat.messages, edit: { index: editing!, text: draft, docs: sendDocs, imgs } };
    setDraft(''); setDocs([]); setImgs([]); setEditing(undefined);
    await turn(c, cmpModel, isNew, back); // cmpModel is never set in a Shielded chat
  }

  /** Streams an answer for a chat that ends with a user message, then saves it. */
  /** With altModel (compare mode) a second model answers the same question in parallel, with its own checks and receipt. */
  /** saveFirst: store the question before asking, so closing the page during the answer does not lose it. */
  function turn(...a: Parameters<typeof answerTurn>) {
    // before the lock, which the browser grants a moment later: the button and Stop must work at once
    abort.current = new AbortController();
    setStreaming(true);
    // NIGHT-51a: the stored draft of a new question waits until the question is stored (the lock below is granted later)
    let release = () => {};
    if (a[2] && !a[0].incognito) askedFirst.current = { id: a[0].id, stored: new Promise<void>((ok) => { release = ok; }) };
    asked.current = release;
    const p = a[0].incognito ? answerTurn(...a) : chats.whileAnswering(a[0].id, () => answerTurn(...a));
    void p.catch(() => {}).finally(release); // never held longer than the turn
    storing.current = p.catch(() => {});
    return p;
  }
  const [checked, setChecked] = useState<{ main?: boolean; alt?: boolean }>({}); // U-thinking: whose enclave check is done, for the line shown before the first word
  async function answerTurn(c: chats.Chat, altModel?: string, saveFirst = false, back?: { messages: chats.Msg[]; edit?: { index: number; text: string; docs: typeof docs; imgs: typeof imgs } }) {
    setNoNew(undefined); setMoved(undefined);
    const search = webOn && !altModel; setWeb(false);
    setAnnounce(altModel ? 'Two models are answering…' : 'Answering…');
    const at = new Date().toISOString();
    let a: chats.Msg = { role: 'assistant', content: '', at, model: c.model, ...(search ? { search: { queries: [], sources: [] } } : {}) };
    let b: chats.Msg | undefined = altModel ? { role: 'assistant', content: '', at, model: altModel } : undefined;
    // Only the messages of this chat change here: the user may open another chat, or set a timer or title, meanwhile.
    const put = (messages: chats.Msg[]) => { live.current = { id: c.id, messages, incognito: c.incognito }; setChat((x) => (x.id === c.id ? { ...x, messages } : x)); };
    const show = () => put([...c.messages, b ? { ...a, alt: b } : a]);
    const later = paced(show); // U-longchat: words are drawn together, so the page stays responsive
    show(); follow.toEnd();
    const signal = abort.current!.signal;
    let stored = false;
    if (!c.incognito) {
      // a stored chat keeps the title and timer it has now (another tab may have set them)
      if (saveFirst) {
        stored = await chats.saveAnswer(c.id, c.messages, c.model, c.saltSecret).then((s) => !!s || chats.save({ ...c }).then(() => true)).catch(() => chats.exists(c.id).catch(() => false));
        asked.current(); // NIGHT-51a: the stored draft may go now
      }
      else stored = await chats.exists(c.id).catch(() => false);
      if (saveFirst && stored) void refresh().catch(() => {});
    }
    // NIGHT-51a: the part that arrived is stored when the page is hidden (a phone may close it there); not for a new try
    // or an edit, whose earlier answer stays until there is another.
    const keepPart = () => {
      if (!stored || back || document.visibilityState !== 'hidden' || !(a.content || a.reasoning)) return;
      const part = (m: chats.Msg): chats.Msg => ({ ...m, error: PAGE_CLOSED_TEXT });
      void chats.saveAnswer(c.id, [...c.messages, { ...part(a), ...(b ? { alt: part(b) } : {}) }], c.model, undefined, shieldMap).catch(() => {});
    };
    document.addEventListener('visibilitychange', keepPart); addEventListener('pagehide', keepPart);
    await startup.current; // a fast first message must not race the free-credit claim
    if (freeWaitRef.current) await settleRef.current().catch(() => {}); // NIGHT-1c: one more try before the message needs them
    setChecked({});
    let shieldMap: ChatShield | undefined; // S1c: placeholders handed out for this turn, stored with the chat
    const run = (model: string, main: boolean, onText: (t: string) => void) => runTurn(cfg, { ...c, model }, {
      onShield: (m) => { if (!main) return; shieldMap = m; setChat((x) => (x.id === c.id ? { ...x, shield: m } : x)); },
      onReasoning: (t) => { if (main) a = { ...a, reasoning: t }; else b = { ...b!, reasoning: t }; later.changed(); },
      onVerified: (x) => { setChecked((s) => ({ ...s, [main ? 'main' : 'alt']: true })); if (main) setV(x.model, x); note1(x.model, x); },
      onDelta: onText,
      onSearch: (x) => { if (main) { a = { ...a, search: x }; later.changed(); } },
      onFailover: (to, why) => { setAnnounce(`The first provider could not answer (${why}). Trying the same model at another provider…`); if (main) { a = { ...a, model: to.id, reasoning: undefined }; setChecked({}); later.changed(); } },
    }, signal, search && main).catch((e) => ({ role: 'assistant', content: '', at, model, error: e.message }) as chats.Msg);
    const [ans, alt] = await Promise.all([
      run(c.model, true, (t) => { a = { ...a, content: t }; later.changed(); }),
      altModel ? run(altModel, false, (t) => { b = { ...b!, content: t }; later.changed(); }) : Promise.resolve(undefined),
    ]);
    later.stop();
    document.removeEventListener('visibilitychange', keepPart); removeEventListener('pagehide', keepPart);
    if (ans.error || alt?.error || ans.stopped) void credits.doubtOpen().then(setDoubtWait).catch(() => {}); // NIGHT-1d
    if (back && keepEarlier(back.messages, ans, alt)) {
      put(back.messages); live.current = undefined; setStreaming(false);
      const e = back.edit, here = chatRef.current.id === c.id && !box.current?.value;
      if (e && here) { editChat.current = c.id; setEditing(e.index); setDraft(e.text); setDocs(e.docs); setImgs(e.imgs); }
      setNoNew({ chat: c.id, error: ans.error, edit: !!e && here });
      setAnnounce(`${ans.error ? `No new answer: ${ans.error.replace(/[.\s]*$/, '.')}` : 'Stopped before any text arrived.'} Your earlier answer is kept.`);
      await refresh();
      return;
    }
    const messages = [...c.messages, alt ? { ...ans, alt } : ans];
    put(messages); live.current = undefined; setStreaming(false);
    setAnnounce(alt ? `Both answers complete${ans.error || alt.error ? ', with an error' : ''}.` : ans.error ? `Error: ${ans.error}` : ans.stopped ? 'Answer stopped.' : 'Answer complete.');
    if (!c.incognito) {
      try {
        // A chat deleted while it was being answered stays deleted (saveAnswer writes only into a stored chat).
        const full = { ...c, messages, ...(shieldMap ? { shield: shieldMap } : {}) };
        const s = stored ? await chats.saveAnswer(c.id, messages, c.model, undefined, shieldMap) : await chats.save(full).then(() => full);
        if (s) {
          if (unsavedRef.current.some((u) => u.chat.id === c.id)) setUnsaved((l) => l.filter((u) => u.chat.id !== c.id)); // this copy has the earlier messages too
          void keepQuietly();
          setHomeTip(true); // NIGHT-1s, NIGHT-1al: whether a tip shows (and which) is decided where it is drawn
          setChat((x) => (x.id === c.id ? { ...x, title: s.title, updatedAt: s.updatedAt, ...(x.ttl === s.ttl ? { expiresAt: s.expiresAt } : {}) } : x));
          if (chatRef.current.id !== c.id) setNote(`${ans.error ? 'No answer' : ans.stopped ? 'Answer stopped' : 'Answer ready'} in "${s.title}".`);
        }
      } catch (e: any) {
        if (!vault.isUnlocked()) return; // locked meanwhile: the question is stored, the answer is not
        setUnsaved((l) => [...l.filter((u) => u.chat.id !== c.id), { chat: { ...c, title: c.title === 'New chat' ? chats.titleFor(c.messages.find((m) => m.role === 'user')!) : c.title, messages }, stored, why: e?.message ?? 'unknown error' }]);
        setAnnounce('This chat could not be saved on this device.');
      }
    }
    await refresh();
    // the model did not search: the gateway released those credits; they are asked about once the wait is over
    if (search && !ans.search?.queries.some((q) => q.ok)) setTimeout(() => { void Promise.all([credits.checkDoubt(cfg), cfg.main2?.key ? credits.mainnet.checkDoubt(cfg) : 0]).then(([a, b]) => a + b).then((n) => { if (n) { void credits.spendable(cfg).then(setBal); setNote(`${nCredits(n)} returned: the model did not search the web.`); } }).catch(() => {}); }, DOUBT_WAIT_MS + 1000);
    setTimeout(() => loadSpeeds().then(setSpeeds).catch(() => {}), 500); // the sample is written just after the answer
  }

  /** U-r0guide: the persona r0 chose for this chat is left out from the next message on (one tap). */
  async function personaOff() {
    const id = chat.id, name = chat.persona?.name ?? 'The persona';
    if (!chat.incognito) { try { await chats.setPersona(id, undefined); } catch (e: any) { setNote(`Could not change this chat: ${e?.message ?? e}`); return; } }
    setChat((x) => (x.id === id ? { ...x, persona: undefined } : x));
    setNote(`${name} is off for this chat. Press Regenerate to answer the last question without it.`);
  }
  /** U-memory: this chat's notes are not sent from the next message on. */
  async function leaveOutMemory() {
    const id = chat.id;
    // stored first, so a reload right after cannot bring them back
    if (!chat.incognito) { try { await chats.setMemory(id, undefined, true); } catch (e: any) { setNote(`Could not change this chat: ${e?.message ?? e}`); return; } }
    setChat((x) => (x.id === id ? { ...x, memory: undefined, memoryOff: true } : x));
    setNote('Memory notes are left out of this chat from the next message on.');
  }
  /** S1-terms: a Shielded message needs the maker's usage policy accepted on this device first (the preview of a new
   *  message asks); asking again or continuing never skips that. */
  function policyBlocked(): boolean {
    if (!isShielded(cfg, chat.model) || policyAccepted()) return false;
    setNote("Shielded models need their maker's usage policy accepted first. Type a message and send it: the preview shows the policy and asks once. Nothing was sent.");
    return true;
  }
  async function regenerate() {
    if (streaming || policyBlocked() || (!navigator.onLine && await heldOffline(OFFLINE_NOW))) return;
    const c = forRegenerate(chat);
    if (!c || holdForCompare({ go: 'again' }) || starting.current || !(await begin())) return;
    await turn(c, cmpModel, false, { messages: chat.messages });
  }
  /** K1-fix: the last question went without keldrin's record: fetch it, attach it to that question and ask again. */
  async function stockAgain(hits: StockHit[]) {
    if (streaming || stockBusy || (!navigator.onLine && await heldOffline(OFFLINE_NOW))) return;
    const id = chat.id;
    setStockBusy(nameList(hits.map((h) => h.symbol)));
    const r = await fetchRecords(cfg, hits).finally(() => setStockBusy(undefined));
    if (!r.docs.length) { setNote(`keldrin gave no record for ${nameList(r.failed.map((f) => f.symbol))} (${r.failed[0]?.why.replace(/[.\s]*$/, '') ?? 'no answer'}). Nothing was asked again.`); return; }
    const c = forRegenerate(chatRef.current), q = c?.messages.at(-1);
    if (!c || c.id !== id || !q || q.role !== 'user' || streaming || starting.current) return;
    const kept = docsOf(q).filter((d) => !r.docs.some((x) => x.name === d.name));
    if (kept.length + r.docs.length > MAX_DOCS) { setNote(`Not attached: a message can hold ${MAX_DOCS} documents.`); return; }
    const { doc: _d, docs: _ds, ...rest } = q;
    const asked = { ...c, messages: [...c.messages.slice(0, -1), { ...rest, ...docFields([...kept, ...r.docs]) }] };
    if (r.failed.length) setNote(`keldrin gave no record for ${nameList(r.failed.map((f) => f.symbol))}.`);
    if (!(await begin())) return;
    setAnnounce(`keldrin's record for ${nameList(r.docs.map((d) => d.name.slice(6)))} is attached. Asking again.`);
    await turn(asked, undefined, false, { messages: chat.messages });
  }
  /** U-speed2: the same question again, with the model's own (longer) thinking. Earlier answer kept if this fails. */
  async function thinkLonger() {
    if (streaming || policyBlocked() || (!navigator.onLine && await heldOffline(OFFLINE_NOW))) return;
    const c = forRegenerate(chat);
    const q = c?.messages.at(-1);
    if (!c || !q || q.role !== 'user' || holdForCompare({ go: 'longer' }) || starting.current || !(await begin())) return;
    const asked = { ...c, messages: [...c.messages.slice(0, -1), { ...q, longer: true }] };
    await turn(asked, cmpModel, false, { messages: chat.messages });
  }
  /** The model stopped at its length limit: ask for the rest as an ordinary, visible message. */
  async function continueCut() {
    if (streaming || policyBlocked() || (!navigator.onLine && await heldOffline(OFFLINE_NOW)) || starting.current || !(await begin())) return;
    await turn(withUserMessage(chat, 'Continue exactly where you stopped.'), undefined, true);
  }

  function startEdit() {
    if (streaming) return;
    const d = editDraft(chat);
    if (!d) return;
    editChat.current = chat.id; setEditing(d.index); setDraft(d.text); setDocs(d.docs.map(attached)); setImgs(d.images);
    requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(d.text.length, d.text.length); });
  }
  /** U-branch: an earlier message is changed in a new chat, so nothing that was said after it is lost. */
  async function editEarlier(i: number) {
    const d = editDraft(chat, i);
    if (streaming || !d) return;
    if ((draft.trim() || docs.length || imgs.length) && !confirm('Replace what is in the message box with this message?')) return;
    if (!leaveOk()) return;
    const f = (await chats.folders().catch(() => [])).find((x) => x.id === list.find((l) => l.id === chat.id)?.folder);
    setEditing(undefined); setGuard(undefined);
    setChat(chats.branchAt(chat, i, list.map((l) => l.title), f));
    setDraft(d.text); setDocs(d.docs.map(attached)); setImgs(d.images);
    setNote(chat.incognito ? 'A new incognito chat that goes on from here.' : 'A new chat that goes on from here. The other one stays as it was.');
    requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(d.text.length, d.text.length); });
  }
  function cancelEdit() { setEditing(undefined); setDraft(''); setDocs([]); setImgs([]); }

  /** Item 136: pasted text loses invisible Unicode (hidden instructions copied from a web page or a file), with a note. */
  function pasteClean(e: ClipboardEvent) {
    setUntyped(true); // W-trade: a pasted swap is never offered on mainnet
    const f = [...(e.clipboardData?.files ?? [])]; // a screenshot or copied files; text wins when both are there (Word, Excel)
    if (f.length && !e.clipboardData!.getData('text/plain')) { e.preventDefault(); void attachAll(f); return; }
    const r = cleanPaste(e, e.currentTarget as HTMLTextAreaElement, (v) => { setDraft(v); setGuard(undefined); });
    if (r) setNote(pasteNote(r));
  }

  async function useAnswer(i: number) {
    if (streaming) return;
    const c = useAlt(chat, i);
    setChat(c);
    if (!(await inStep())) return; // another tab is ahead: its copy is on screen now, and nothing is saved over it
    setNote('Follow-up questions now build on this answer.');
    if (!c.incognito) await chats.saveAnswer(c.id, c.messages, c.model, c.saltSecret);
  }

  /** One answer with its text, status, checks and actions. In compare mode it is one of two columns. */
  function answer(m: chats.Msg, i: number, col?: 'main' | 'alt') {
    const live = answeringHere && i === chat.messages.length - 1;
    return <>
      {typeof m.reasoning === 'string' && m.reasoning && <Reasoning text={m.reasoning} thinking={!!live && !m.content} />}
      <Markdown text={m.content} />
      {live && !m.content && !m.reasoning && <p class="small muted waiting">{checked[col ?? 'main'] || m.shielded || shOn ? 'Waiting for the model…' : 'Checking the enclave…'}</p>}
      <SearchRecord m={m} live={!!live} />
      {!live && m.content && <InvisibleNote text={m.content} />}
      {!live && !m.content && !m.error && !m.stopped && typeof m.reasoning === 'string' && m.reasoning && <div class="small muted no-answer">The model used its output on reasoning and gave no answer. Try again{canQuick && !quick && !shortHere && m.model === chat.model ? ' with Quick turned on under the message box' : ', or ask for a shorter answer'}.</div>}
      {m.error && <div class="error" role="alert">{m.error}{errorDoc(m.error) && <> <DocLink href={errorDoc(m.error)} what="why this message was not sent" /></>}{m.error.startsWith(NOT_ANSWERING) && !strictMode() && activeRelay(cfg) === 'enclave' && <> <button class="link" onClick={() => { useR0ThisSession(); setRelayNote("This session uses r0's relay. Send the message again."); }}>{USE_R0_ONCE}</button></>}{m.error.startsWith(NOT_ANSWERING) && relayNote && <span role="status"> {relayNote}</span>}{!live && m.content && col === undefined && i === chat.messages.length - 1 && !streaming && <> The part above is kept. <button class="link" onClick={continueCut}>Continue</button></>}</div>}
      {!live && m.cut && m.content && <div class="small muted cut-note">The model reached its length limit, so this answer ends early.{col === undefined && i === chat.messages.length - 1 && !streaming && <> <button class="link" onClick={continueCut}>Continue</button></>}</div>}
      {!live && !!m.imagesLeft && <div class="small muted">{m.imagesLeft} older picture{m.imagesLeft === 1 ? ' was' : 's were'} not sent again with this question: the chat is too large for one message.</div>}
      {m.stopped && <div class="small muted">Stopped{m.content ? '' : ' before any text arrived'}.</div>}
      {!m.verify && !live && (m.restored?.kind === 'chatgpt' || m.restored?.kind === 'claude') && <div class="small muted imported">From {SOURCE_NAME[m.restored.kind]}, imported on {m.restored.at.slice(0, 10)}. Not checked by r0. <button class="act" aria-label="Copy answer" onClick={async () => { if (await copyChat(m.content)) setNote(answerCopiedNote()); }}><Icon name="copy" size={13} />Copy</button></div>}
      {m.shielded && !live && (m.content || m.reasoning) && <AnswerRow a={acts(m, i, col)}
        receipt={<button class="act receipt-act r-none" onClick={() => { setNoRcpt(m); setSheet('noreceipt'); }} aria-label="No receipt. Why"><Icon name="receipt" size={20} w={1.35} />No receipt</button>} />}
      {m.verify && !live && (
        <MessageVerify m={m} cfg={cfg} idx={col === 'alt' ? `${i}-alt` : i} onReceipt={() => { setReceipt(m.receipt); setReceiptNonce(m.verify?.nonce); setReceiptMsg(m); setSheet('receipt'); }} a={acts(m, i, col)} />
      )}
      {col === undefined && i === chat.messages.length - 1 && !live && !streaming && !m.shielded && againHits.length > 0 && (
        <div class="stock-again"><span class="small muted">This answer had no live data. One tap fetches keldrin's record and answers the same question again.</span>
          <button class="btn small" disabled={!!stockBusy} onClick={() => void stockAgain(againHits)}
          title={`Sends only the token address of ${nameList(againHits.map((h) => h.symbol))} through r0's relay; r0's server asks keldrin. Then the same question is answered again with keldrin's record.`}>
          <Icon name="search" size={13} />{stockBusy ? `Checking ${stockBusy}…` : `Check ${nameList(againHits.map((h) => h.symbol))} with keldrin`}</button></div>
      )}
    </>;
  }

  async function copyLast() {
    const last = [...chat.messages].reverse().find((m) => m.role === 'assistant' && m.content);
    if (last && await copyChat(last.content)) setNote(answerCopiedNote());
  }

  useLayoutEffect(() => { // re-bound synchronously after every render so it never acts on stale state (e.g. a just-closed sheet)
    const k = (e: KeyboardEvent) => {
      if (onInfoPage()) return; // the chat is behind the page: its shortcuts wait
      if (e.key === 'Escape' && drawer) { setDrawer(false); return; }
      if ((sheet && !((sheet === 'receipt' || sheet === 'verify') && wide)) || document.querySelector('.picker .sheet, .tools')) return; // the open sheet handles its own keys (APP-look: the receipt column on the desktop is no sheet) (Esc closes it, and must not also stop an answer)
      const a = globalAction(e);
      if (!a) return;
      if (a === 'stop') { if (streaming) { abort.current?.abort(); e.preventDefault(); } else if (editing !== undefined && !sheet) { cancelEdit(); e.preventDefault(); } return; }
      e.preventDefault();
      if (a === 'newChat') fresh();
      else if (a === 'focus') box.current?.focus();
      else if (a === 'search') { setDrawer(true); searchBox.current?.focus(); requestAnimationFrame(() => searchBox.current?.focus()); } // again after the mobile drawer opens
      else if (a === 'copyLast') copyLast();
      else if (a === 'regenerate') regenerate();
      else if (a === 'models') (document.querySelector('.model-btn') as HTMLButtonElement | null)?.click();
      else if (a === 'help') setSheet('keys');
      else if (a === 'panic') { if (panicArmed) onPanic(); else { setPanicArmed(true); setDrawer(true); } }
    };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  });

  // U-autolock. A device key opens by itself, so there is nothing to lock.
  const [lockable, setLockable] = useState(false);
  const autoLock = useRef(onLock); autoLock.current = onLock;
  useEffect(() => { void vault.getMeta().then((x) => setLockable(!!x && x.method !== 'device')).catch(() => {}); }, [sheet]);
  /** The unsent text is written first (at most a second): once locked, nothing can be. */
  const lockAfterSave = async (reason?: string) => { await Promise.race([flushDraft.current(), new Promise((ok) => setTimeout(ok, 1000))]); autoLock.current(reason); };
  const lockNow = () => {
    if (!(unsaved.length ? confirm('Lock now? Messages that could not be saved will be gone.') : leaveOk())) return;
    // U-lockanswer: an answer being written is stopped, and what is there of it is saved, before the key is gone
    const written = streamingRef.current ? storing.current : undefined;
    if (written) abort.current?.abort();
    void Promise.race([Promise.resolve(written), new Promise((ok) => setTimeout(ok, 3000))]).then(() => lockAfterSave());
  };
  useEffect(() => {
    if (!lockable) return;
    return watchIdle({ busy: () => streamingRef.current || unsavedRef.current.length > 0, lock: (n) => { void lockAfterSave(`Locked by itself: r0 was not used for ${n === 60 ? '1 hour' : `${n} minutes`}.`); } });
  }, [lockable]);
  const leaveOk = () => !chat.incognito || chat.messages.length === 0 || confirm('Leave this incognito chat? It is not saved, so it will be gone.');
  /** The chat that is shown now; undefined when it stayed as it was. */
  async function open(id: string): Promise<chats.Chat | undefined> {
    if (id === chat.id || !leaveOk()) return undefined;
    const seq = ++openSeq.current, from = chatRef.current.id;
    openingRef.current = id; setOpening(id);
    let c: chats.Chat | undefined;
    try { c = await chats.load(id); } finally { if (seq === openSeq.current) { openingRef.current = ''; setOpening(''); } }
    // a later click, New chat or anything else that changed the shown chat meanwhile wins
    if (!c || seq !== openSeq.current || chatRef.current.id !== from) return undefined;
    const u = unsaved.find((x) => x.chat.id === id);
    const next = live.current?.id === id ? { ...c, messages: live.current.messages } : u ? { ...c, messages: u.chat.messages } : c;
    setChat(next); setDrawer(false);
    return next;
  }
  /** U-print: open the chat if it is not the one shown, let it render, then the browser's print window (which also
   *  saves a PDF). Only the conversation is printed (see @media print in style.css). */
  async function printChat(id: string) {
    if (id !== chat.id && !(await open(id))) return;
    setDrawer(false);
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    print();
  }
  /** A new chat keeps the persona choice, with the persona's current text (or none if it was deleted). */
  const carryPersona = () => personas.forChat(chat.persona && !chat.persona.auto ? plist.find((x) => x.id === chat.persona!.id) : undefined); // U-r0guide: r0's own choice is not carried on
  /** U-newfocus: type on at once after New chat or Stop. Not on a phone, where it would open the keyboard. */
  const toBox = () => { if (!isPhone()) requestAnimationFrame(() => box.current?.focus()); };
  // SA-keyboard: the chat opens after setup or unlock with focus on <body> (the screen that had it is gone); a keyboard
  // user then starts at the top of the page. Give it to the message box, unless something on the page already took it.
  // NIGHT-49a: on a phone (no box focus: it would open the keyboard) the set-up screen went away with the focus, so a
  // screen reader was left on nothing; it now starts on the chat's title.
  useEffect(() => { if (focusLost()) { if (isPhone()) titleRef.current?.focus({ preventScroll: true }); else toBox(); } }, []);
  function fresh() { if (!leaveOk()) return; const c = chats.newChat(chat.model, chat.messages.length === 0 && !chat.incognito ? chat.ttl : undefined); if (chat.incognito) c.incognito = true; c.persona = carryPersona(); setChat(c); setDrawer(false); toBox(); }
  function setIncognito(on: boolean) {
    if (!on && chat.incognito && chat.messages.length && !confirm('Turn off incognito? This chat is not saved and will be gone.')) return;
    const c = chats.newChat(chat.model); if (on) c.incognito = true; c.persona = carryPersona(); setChat(c);
  }
  async function setTtl(t: chats.Ttl) {
    const id = chat.id;
    // U-ttlpast: the timer counts from the chat's start, so a short timer on an older chat ends at once; that deletes the
    // whole chat at the next check. Ask first, in words.
    const ends = !!t && !!chat.messages.length && Date.parse(chats.expiryOf(chat.createdAt, t)) <= Date.now() + 60_000;
    if (ends && !confirm(`This chat started ${ago(chat.createdAt)}. A timer of ${TTL_WORDS[t!]} counts from its start, so it ends now and the whole chat will be deleted. Delete it?`)) return;
    setChat((c) => (c.id === id ? { ...c, ttl: t, expiresAt: t && c.messages.length ? chats.expiryOf(c.createdAt, t) : undefined } : c));
    if (chat.messages.length) { await chats.setTimer(id, t); await refresh(); }
    if (ends) { setUnsaved((l) => l.filter((u) => u.chat.id !== id)); if (id === live.current?.id) abort.current?.abort(); await chats.remove(id); setChat((c) => (c.id === id ? chats.newChat(c.model) : c)); await refresh(); setNote('Chat deleted: its timer had ended.'); }
  }
  /** A message holds up to MAX_DOCS documents, MAX_IMAGES images and one audio file; what does not fit is named. */
  /** U-searchjump: opens a search result at the message that matched. */
  async function openHit(h: Hit, q: string) {
    const mark = (count: number) => { if (h.msg === undefined) return; found.mark({ chat: h.id, msg: h.msg, terms: terms(q) }, count); setAnnounce('Opened at the message that matches.'); };
    if (h.id === chat.id) { setDrawer(false); mark(chat.messages.length); return; }
    const c = await open(h.id);
    if (c) mark(c.messages.length);
  }
  async function attachAll(files: File[]) {
    setNote('');
    if (!curModel?.images && !shChat && imgCand) {
      const pics = files.filter((f) => !isAudioFile(f) && isImageFile(f));
      if (pics.length) {
        files = files.filter((f) => !pics.includes(f));
        setHeldPics((h) => [...h, ...pics.filter((f) => !h.some((x) => x.name === f.name && x.size === f.size))].slice(0, Math.max(0, MAX_IMAGES - imgsNow.current.length)));
        setImgElseOff(false); setAnnounce(`${curModel?.name ?? 'This model'} does not read images. The image is not attached yet.`);
      }
    }
    const kinds = new Set<string>(), left: string[] = [];
    let room = MAX_DOCS - docsNow.current.length - reading.length;
    const round = readRound.current;
    // Pictures share one size limit, so how small each has to be follows from how many there will be.
    let slots = MAX_IMAGES - imgsNow.current.length;
    const cap = imageCap(imgsNow.current.length + Math.min(slots, files.filter((f) => !isAudioFile(f) && isImageFile(f)).length));
    for (const f of files) {
      if (round !== readRound.current) return;
      const k = isAudioFile(f) ? 'audio' : isImageFile(f) ? 'image' : 'document';
      if (k === 'document' ? room <= 0 : k === 'image' ? slots <= 0 : kinds.has(k)) { left.push(f.name); continue; }
      kinds.add(k);
      setReading((l) => [...l, f.name]);
      const ok = await attach(f, files.length > 1, cap).finally(() => round === readRound.current && setReading((l) => { const i = l.indexOf(f.name); return l.filter((_, n) => n !== i); }));
      if (ok && k === 'document') room--;
      if (ok && k === 'image') slots--;
    }
    if (left.length) addNote(`Not attached: ${left.slice(0, 3).join(', ')}${left.length > 3 ? ` and ${left.length - 3} more` : ''}. A message can hold ${MAX_DOCS} documents and ${MAX_IMAGES} images.`);
  }
  const stopReading = () => { readRound.current++; setReading([]); box.current?.focus(); };
  const addNote = (t: string) => setNote((n) => (n ? `${n} ${t}` : t));
  /** True when the file is attached. `named`: one of several, so an error says which. */
  async function attach(f: File, named = false, cap = imageCap(1)): Promise<boolean> {
    const round = readRound.current, stopped = () => round !== readRound.current;
    const fail = (why: string) => { if (!stopped()) addNote(named ? `${f.name}: ${why}` : why); return false; };
    if (isAudioFile(f)) {
      const am = audioModel(cfg);
      if (!am) return fail('Speech to text is not available right now.');
      if (f.size > am.maxBytes) return fail(`This audio file is ${sizeText(f.size)}; the limit is ${sizeText(am.maxBytes)} (about 6 minutes of a voice recording). Shorten it, or record a shorter clip.`);
      const bytes = new Uint8Array(await f.arrayBuffer());
      if (stopped()) return false;
      setAudio({ name: f.name, type: f.type, bytes }); setAnnounce('Audio file ready to transcribe.');
      return true;
    }
    if (isImageFile(f)) {
      // P2: only models that read images get one; the picture is re-drawn here (metadata dropped) and sent encrypted.
      if (!curModel?.images) return fail(`${curModel?.name ?? 'This model'} does not read images. Pick a model tagged "Reads images" in the model list.`);
      try {
        if (!await addPictures([await readImage(f, cap)], cap, stopped)) return false;
        setAnnounce('Image attached.'); box.current?.focus();
        return true;
      } catch (x: any) { return fail(x.message); }
    }
    try {
      const d = attached(await readDocument(f));
      if (stopped()) return false;
      setDocs((l) => (l.length >= MAX_DOCS || l.some((x) => x.name === d.name && x.text === d.text) ? l : [...l, d])); // the same file twice is one
      setAnnounce(`${d.name} attached.`); box.current?.focus();
      return true;
    } catch (x: any) {
      if (!(x instanceof NoTextInPdf) || !curModel?.images || stopped()) return fail(x.message);
      // U-scanpdf: its pages go as pictures
      const room = MAX_IMAGES - imgsNow.current.length;
      if (room <= 0) return fail(`This PDF is a scan, and its pages would go as pictures. A message can hold ${MAX_IMAGES}; remove one first.`);
      try {
        const { scanPages, pageNames } = await import('../lib/scanPdf.ts');
        const s = await scanPages(f, room, (n) => imageCap(imgsNow.current.length + n), stopped);
        if (!await addPictures(s.pictures, s.cap, stopped)) return false;
        const left = s.of > s.pages[s.pages.length - 1];
        addNote(`${f.name} is a scan: ${s.of === 1 ? 'its page is' : `${pageNames(s.pages)} of ${s.of} ${s.pages.length === 1 ? 'is' : 'are'}`} attached as ${s.pages.length === 1 ? 'a picture' : 'pictures'}.${left ? ' For the others, attach them as a PDF of their own.' : ''}`);
        box.current?.focus();
        return true;
      } catch (y: any) { return fail(y.message); }
    }
  }
  /** Attaches pictures; the ones that are there already are made smaller when all have to share the room. */
  async function addPictures(add: ImageAttachment[], cap: number, stopped: () => boolean): Promise<boolean> {
    const fitted = new Map(await Promise.all(imgsNow.current.map(async (i) => [i, await fitImage(i, cap)] as const)));
    if (stopped()) return false;
    setImgs((l) => [...l.map((y) => fitted.get(y) ?? y), ...add.filter((x) => !l.some((y) => y.sha256 === x.sha256))].slice(0, MAX_IMAGES));
    return true;
  }
  /** W1, W7: a report made on this device takes the place of an earlier one; the user's own documents stay. */
  function attachReport(r: { name: string; text: string; summary: string }): boolean {
    const own = docsNow.current.filter((d) => !d.wallet);
    if (own.length >= MAX_DOCS) { setNote(`Not attached: a message can hold ${MAX_DOCS} documents. Remove one first.`); return false; }
    setDocs([...own, attached({ name: r.name, text: r.text, truncated: false, wallet: r.summary })]);
    return true;
  }
  async function pickFile(e: Event) {
    const f = [...((e.target as HTMLInputElement).files ?? [])];
    (e.target as HTMLInputElement).value = '';
    await attachAll(f);
  }

  const s = stateLabel(v);
  // ---- APP-look ----
  const kind = lineKind(v, vBusy, shOn, cfg.mode === 'demo');
  const lineLabel = `Verification details for ${modelName(chat.model)}: ${badgeLong(v, vBusy, last[chat.model])}`;
  const shReader = shOn ? (model?.family || providerName(cfg, model?.provider ?? '')) : undefined;
  const agoText = useAgo(v?.verifiedAt);
  const canSend = (!!draft.trim() || !!docs.length || !!imgs.length) && !held && reading.length === 0 && !opening;
  const [tools, setToolsOpen] = useState(false);
  const [, setToolsLoaded] = useState(!!toolsMod);
  const setTools = (on: boolean) => { if (on && !toolsMod) void loadTools().then(() => setToolsLoaded(true)).catch(() => {}); setToolsOpen(on); };
  const plusRef = useRef<HTMLButtonElement>(null);
  const [examples, setExamples] = useState<boolean>();
  const showEx = examples ?? svagChat === chat.id;
  useEffect(() => { setTools(false); setExamples(undefined); }, [chat.id]);
  const wide = useMedia('(min-width: 1180px)');
  // the small line arrives in the bar when the first message of this chat is sent
  const [arrive, setArrive] = useState(false);
  const lenRef = useRef({ id: chat.id, n: chat.messages.length });
  useEffect(() => {
    const o = lenRef.current; lenRef.current = { id: chat.id, n: chat.messages.length };
    if (o.id !== chat.id || o.n !== 0 || !chat.messages.length) return;
    setArrive(true); const t = setTimeout(() => setArrive(false), 400); return () => clearTimeout(t);
  }, [chat.id, chat.messages.length]);
  // own messages: their buttons show on hover, focus or a long press
  const [pressed, setPressed] = useState<number>();
  const lp = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (pressed === undefined) return;
    const f = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest('.msg.show-acts')) setPressed(undefined); };
    addEventListener('pointerdown', f, true); return () => removeEventListener('pointerdown', f, true);
  }, [pressed]);
  useEffect(() => setPressed(undefined), [chat.id]);
  const longPress = (i: number) => ({
    onPointerDown: (e: PointerEvent) => { if (e.pointerType === 'mouse') return; clearTimeout(lp.current); lp.current = window.setTimeout(() => setPressed(i), 450); },
    onPointerUp: () => clearTimeout(lp.current), onPointerLeave: () => clearTimeout(lp.current), onPointerCancel: () => clearTimeout(lp.current),
    onContextMenu: () => { if (matchMedia('(hover: none)').matches) setPressed(i); },
  });
  const [noRcpt, setNoRcpt] = useState<chats.Msg>();
  const thisModel = curModel?.name ?? model?.name ?? 'This model';
  const toolChips = <>
    {imgTool && imageModel(cfg) && <ToolChip label="Make image" off={() => setImgTool(false)} offLabel="Close Make image" />}
    {webOn && <ToolChip label="Web search" off={() => { setWeb(false); box.current?.focus(); }} offLabel="Turn off web search" disabled={streaming} />}
    {shortHere && longer && <ToolChip label="Think longer" off={() => { setLonger(false); setAnnounce('Short thinking for the next message.'); }} offLabel="Turn off Think longer" disabled={streaming} />}
    {canQuick && !shortHere && quick && <ToolChip label="Quick" off={() => { setQuickOn(false); setQuick(false); setAnnounce('Quick answers off.'); }} offLabel="Turn off quick answers" disabled={streaming} />}
    {cmpOn && <ToolChip label={cmpModel ? `Compare: ${modelName(cmpModel)}` : held ? 'Compare: checking the second model, then both answer…' : 'Compare'} off={() => setCompare(false)} offLabel="Turn off Compare" disabled={streaming} />}
    {chat.persona && chat.messages.length === 0 && <ToolChip label={`Persona: ${chat.persona.name}`} off={() => setChat({ ...chat, persona: undefined })} offLabel="No persona" />}
    {!chat.incognito && chat.ttl && <ToolChip label={`Gone in ${TTL_WORDS[chat.ttl]}`} off={() => void setTtl(null)} offLabel="Turn off the timer" />}
    {chat.incognito && <ToolChip label="Incognito" off={() => setIncognito(false)} offLabel="Turn off incognito. Incognito: this chat is not saved on this device. It is gone when you leave it." />}
  </>;
  const pickPersona = (id: string) => {
    const p = plist.find((x) => x.id === id);
    if (!chat.messages.length) { setChat({ ...chat, persona: id === chat.persona?.id ? chat.persona : personas.forChat(p) }); return; }
    if (!leaveOk()) return;
    const c = chats.newChat(chat.model); if (chat.incognito) c.incognito = true; c.persona = personas.forChat(p); setChat(c);
    setNote(p ? `New chat with ${p.name}.` : 'New chat without a persona.');
  };
  const fileAccept = `${DOC_ACCEPT}${curModel?.images || (!shChat && imgCand) ? ',' + IMAGE_TYPES.join(',') : ''}${audioModel(cfg) ? ',audio/*,.mp3,.m4a,.wav,.ogg,.opus,.webm,.flac,.aac' : ''}`;
  const fileTitle = `Attach up to ${MAX_DOCS} documents: PDF, Word, Excel or PowerPoint files (up to ${MAX_PDF_BYTES / 1e6} MB) or text files (up to ${MAX_TEXT_BYTES / 1e6} MB)${curModel?.images ? `, and up to ${MAX_IMAGES} images` : ''}. ${audioModel(cfg) ? ' An audio file is turned into text first.' : ''} Read on your device, sent only encrypted.`;
  const Tools = toolsMod?.Tools;
  const toolsEl = Tools && <Tools onClose={() => setTools(false)} anchor={plusRef} disabled={streaming}
    photo={{ accept: IMAGE_TYPES.join(','), why: curModel?.images || (!shChat && imgCand) ? undefined : `${thisModel} does not read images.`, onFiles: (f) => void attachAll(f) }}
    file={{ title: fileTitle, inputId: 'r0-file' }}
    makeImage={imageModel(cfg) ? { on: imgTool, toggle: () => setImgTool(!imgTool) } : { on: false, toggle: () => {}, why: 'Not offered right now.' }}
    web={webAny ? { on: webOn, value: curModel?.webSearch ? nCredits(curModel.webSearch) : webCand?.webSearch ? nCredits(webCand.webSearch) : undefined,
      toggle: () => { if (webOn) { setWeb(false); return; } if (!curModel?.webSearch) { checkWeb(); setWebElse(!webElse); setTools(false); return; } setCompare(false); setWeb(true); } }
      : { on: false, toggle: () => {}, why: 'No model offers web search right now.' }}
    longer={shortHere ? { on: longer, toggle: () => { setLonger(!longer); setAnnounce(longer ? 'Short thinking for the next message.' : 'Think longer: the next message lets the model think as long as it wants.'); } }
      : !canQuick ? { on: false, toggle: () => {}, why: `${thisModel} has no setting for how long it thinks.` } : undefined}
    quick={canQuick && !shortHere ? { on: quick, toggle: () => { setQuickOn(!quick); setQuick(!quick); setAnnounce(quick ? 'Quick answers off.' : 'Quick answers on: the model thinks less before it answers.'); } } : undefined}
    compare={shChat ? { value: '', choices: [], pick: () => {}, why: 'Compare is for two Verified models.' }
      : !cmpAny && !compare ? { value: '', choices: [], pick: () => {}, why: 'No other verified model right now.' }
      : { value: cmpOn ? (cmpModel ? modelName(cmpModel) : 'On') : 'Off', current: cmpOn ? (cmpModel ?? 'on') : '', open: checkRest,
        choices: [{ id: '', label: 'Off' }, ...(cmpOpts.length ? cmpOpts.map((o) => ({ id: o.id, label: `with ${o.name} (+${o.credits} cr)` })) : [{ id: 'on', label: 'On', note: 'Ask two verified models at once. Uses credits for both.' }])],
        state: cmpOpts.length ? undefined : held ? 'checking the second model, then both answer…' : restBusy ? 'checking the other models…' : 'no other verified model right now',
        pick: (id) => { if (!id) { setCompare(false); return; } checkRest(); if (id !== 'on') setCompareWith(id); setCompare(true); setWeb(false); } }}
    persona={{ value: chat.persona?.name ?? 'None', current: chat.persona?.id ?? '', pick: pickPersona, extra: { label: 'Manage personas', run: () => { setTools(false); setSheet('personas'); } },
      choices: [{ id: '', label: 'None' }, ...(chat.persona && !plist.some((x) => x.id === chat.persona!.id) ? [{ id: chat.persona.id, label: chat.persona.name }] : []), ...plist.map((p) => ({ id: p.id, label: p.name }))] }}
    wallet={{ open: () => setSheet('wallet') }}
    ttl={chat.incognito ? { value: '', choices: [], pick: () => {}, why: 'Incognito chats are never saved.' }
      : { value: chat.ttl ? TTL_WORDS[chat.ttl] : 'Off', current: String(chat.ttl ?? null), choices: TTL_CHOICES.map(([t, l]) => ({ id: String(t), label: l })), pick: (id) => void setTtl(id === 'null' ? null : id as chats.Ttl) }}
    incognito={{ on: !!chat.incognito, toggle: () => setIncognito(!chat.incognito) }} />;
  /** The actions under an answer (Receipt is drawn by the row's owner). */
  const acts = (m: chats.Msg, i: number, col?: 'main' | 'alt'): AnswerActions => {
    const lastOne = i === chat.messages.length - 1;
    return {
      copy: m.content ? async () => { if (await copyChat(m.content)) setNote(answerCopiedNote()); } : undefined,
      copyLabel: col ? `Copy answer from ${modelName(m.model)}` : 'Copy answer',
      again: col !== 'alt' && lastOne && !streaming && forRegenerate(chat) ? { label: m.error ? 'Try again' : 'Regenerate answer', text: m.error ? 'Try again' : undefined, run: regenerate } : undefined,
      share: m.content && m.receipt?.core.partsHash && m.receipt.salt ? () => { setShareOf(m.receipt); setSheet('share'); } : undefined,
      shareLabel: col ? `Share answer from ${modelName(m.model)}` : 'Share answer',
      think: col !== 'alt' && lastOne && !streaming && m.quickAuto && !m.error && forRegenerate(chat) ? () => void thinkLonger() : undefined,
      remember: m.content && memory.usable(chat) ? () => { setMemSeed({ text: memory.clean(m.content).slice(0, memory.MAX_TEXT), folder: list.find((l) => l.id === chat.id)?.folder }); setSheet('memory'); } : undefined,
      print: () => void printChat(chat.id),
      read: m.content ? <ReadAloud cfg={cfg} text={m.content} incognito={!!chat.incognito} onSpent={() => { void credits.spendable(cfg).then(setBal); }} onNote={setNote} /> : undefined,
      cont: col === 'alt' && lastOne && !m.error ? <button class="act" onClick={() => useAnswer(i)} aria-label={`Continue with the answer from ${modelName(m.model)}`}><Icon name="next" size={16} />Continue with this</button> : undefined,
    };
  };
  const tokens = roughTokens(chat, weigh(draft) + docs.reduce((n, d) => n + weigh(d.text), 0));
  const tooLong = !!curModel?.context && (!!draft.trim() || !!docs.length) && tokens > curModel.context - Math.min(curModel.maxOutput ?? 0, curModel.context / 2);
  // Item 128: the link sheet compares a link with this chat. Review 130: set in an effect and cleared on unmount
  // (lock, panic), so no decrypted text stays reachable after the vault is closed.
  useEffect(() => { setLinkTexts(() => conversationTexts(chat.messages, chat.persona)); return () => setLinkTexts(() => []); }, [chat]);
  return (
    <div class={`app ${((sheet === 'receipt' && receipt) || sheet === 'verify') && wide ? 'with-col' : ''}`}>
      <LinkSheet />
      <aside class={`drawer ${drawer ? 'open' : ''}`} aria-label="Chats and settings" ref={drawerRef}>
        <div class="drawer-head"><Brand size={22} /><button class="x mobile" onClick={() => setDrawer(false)} aria-label="Close menu"><Icon name="close" /></button></div>
        <button class="drow new-row" onClick={fresh}><Icon name="newchat" size={18} w={1.35} />New chat</button>
        <History onNewIn={(f) => { if (!leaveOk()) return; setChat(chats.newChatIn(f, chat.model)); setDrawer(false); toBox(); }}
          onInstructions={(f) => { setFolderEdit(f); setDrawer(false); setSheet('folder'); }} onPrint={(id) => void printChat(id)} modelName={modelName} list={list} current={chat.id} onOpen={open} onHit={openHit} onChanged={refresh} timeLeft={timeLeft} searchRef={searchBox}
          onDeleted={(id) => { setUnsaved((l) => l.filter((u) => u.chat.id !== id)); if (id === live.current?.id) abort.current?.abort(); if (id === chat.id) setChat(chats.newChat(chat.model)); }}
          onRenamed={(id, title) => setChat((c) => (c.id === id ? { ...c, title: title.replace(/\s+/g, ' ').trim().slice(0, 80) } : c))} />
        <div class="drawer-foot">
          <AccountMenu onLock={lockable ? lockNow : undefined} credits={bal} keys={!isPhone()} onPanic={onPanic} panicArmed={panicArmed} setPanicArmed={setPanicArmed}
            onSheet={(k) => { if (k !== 'keys') setDrawer(false); setSheet(k); }} onPage={() => setDrawer(false)} />
        </div>
      </aside>
      {drawer && <div class="scrim" onClick={() => setDrawer(false)} />}
      <div class="sr-only" role="status" aria-live="polite">{announce}</div>
      <main class="main">
        <h1 class="sr-only" tabIndex={-1} ref={titleRef}>r0 chat</h1>
        <header class="top">
          <button class="icon mobile menu-btn" onClick={() => setDrawer(true)} aria-label="Menu"><Icon name="menu" size={24} w={1.35} /></button>
          <div class="top-mid">
            {cfg.mode === 'demo' && !shOn ? <Badge model={modelName(chat.model)} v={v} busy={vBusy} before={last[chat.model]} onClick={() => setSheet('verify')} />
              : chat.messages.length > 0 && (shOn ? <MiniLine kind="shield" label={SHIELDED_LINE} arrive={arrive} />
                : <MiniLine kind={kind} label={lineLabel} onClick={() => setSheet('verify')} arrive={arrive} />)}
            <ModelPicker models={models} shielded={shModels} trial={cfg.shielded?.trial?.models} invited={invited} vmap={vmap} last={last} speeds={speeds} current={chat.model} disabled={streaming} onPick={(id) => setChat({ ...chat, model: id })} onOpen={checkRest}
              details={({ m, close, use, extra, shielded }) => shielded ? <Sheet title={m.name} onClose={close}>{extra}{use && <div class="sheet-use"><button class="btn" onClick={use}>Use this model</button></div>}</Sheet> : <CheckedSheet key={m.id} modelName={m.name} extra={extra} onClose={close} v={vmap[m.id] ?? (m.id === chat.model ? v : undefined)} cfg={cfg} busy={rowBusy === m.id || !vmap[m.id]} onReverify={() => recheckRow(m.id)} same={sameCount(m)} pick={{ use }} incognito={chat.incognito} onReceipt={openLastReceipt} />} />
          </div>
          <button class="icon mobile newchat-btn" onClick={fresh} aria-label="New chat"><Icon name="newchat" size={22} w={1.35} /></button>
        </header>
        {cfg.mode === 'demo' && <div class="banner">DEMO MODE: simulated enclave with canned answers. Not private. No real provider is connected yet.</div>}
        <section class={`msgs ${chat.messages.length === 0 ? 'is-empty' : ''}`} ref={follow.ref} onScroll={follow.onScroll}>
          {chat.messages.length > 0 && <PrintHead title={chat.title} createdAt={chat.createdAt} incognito={!!chat.incognito} />}
          {chat.messages.length === 0 && (
            <div class="empty">
              <BigLine kind={kind} model={model ? shortName(model.name, allNames) : chat.model} reader={shReader} lineLabel={shOn ? SHIELDED_LINE : lineLabel} onLine={shOn ? undefined : () => setSheet('verify')}
                below={cfg.mode === 'demo' && !shOn ? <>Demo mode: a simulator on r0's server answers and could read your messages. Do not send anything sensitive. <button class="link see-how" aria-haspopup="dialog" onClick={() => setSheet('verify')}>See how</button></>
                  : <>{kind === 'ok' ? `Checked by your device ${agoText}. `
                    : kind === 'check' ? 'Your device is checking the machine. Nothing is sent before that. '
                    : kind === 'shield' ? 'Names and other details your device finds are swapped first. Some can be missed. '
                    : `${stateWords(v)} `}
                    {kind !== 'check' && kind !== 'unreached' && <button class="link see-how" aria-haspopup="dialog" onClick={() => setSheet('verify')}>See how</button>}
                    {kind === 'unreached' && <button class="link" onClick={() => void doVerify(true)}>Try again</button>}
                  </>}>
                {kind === 'bad' && <button class="btn ghost other-model" onClick={() => (document.querySelector('.model-btn') as HTMLButtonElement | null)?.click()}>Pick another model</button>}
                {shOn && <p class="small muted trial-line">{trialN !== undefined ? `Free trial messages left today: ${trialN}.` : 'Paid with Shielded credits, not Verified ones.'}</p>}
                {chat.incognito && <p class="small muted incog-line">Incognito: this chat is not saved on this device. It is gone when you leave it.</p>}
                {chat.startIn && <p class="small muted start-in">This chat will be in the folder {chat.startIn.name}.</p>}
                {chat.persona?.id.startsWith(ROOMS_PREFIX) && <p class="small alone-line">{ALONE_LINE}</p>}
                {withNote && !chat.persona && <p class="small muted alone-line" role="status">{withNote}</p>}
                {chat.persona && <p class="small muted persona-preview">{chat.persona.prompt}</p>}
                {memCount > 0 && <p class="small muted memory-line">{memory.usable(chat) ? `Memory is on: notes that match your first question go with it (${memCount} saved).` : chat.incognito ? 'Memory is not used in incognito chats.' : 'Memory is not used in disappearing chats.'} <button class="link" onClick={() => { setMemSeed(undefined); setSheet('memory'); }}>Memory</button></p>}
                <p class="small examples-line"><button class="link" aria-expanded={showEx} onClick={() => setExamples(!examples)}>Examples</button></p>
                {showEx && <div class="starters" role="group" aria-label="Example prompts">
                  {(svagChat === chat.id ? SVAG_EXAMPLES : STARTERS.filter((t) => t !== HOW_KNOW)).map((t) => <button key={t} class="starter"
                    onClick={() => { setDraft(t); box.current?.focus(); }}>{t}</button>)}
                </div>}
              </BigLine>
            </div>
          )}
          {chat.persona && chat.messages.length > 0 && (
            <div class="persona-row"><details class="persona-chip small"><summary>{chat.persona.id.startsWith('f-') ? 'Instructions of the folder' : 'Persona:'} <b>{chat.persona.name}</b></summary><p class="muted">{chat.persona.prompt}</p></details>
              {chat.persona.auto && <button class="link small guide-off" disabled={streaming} onClick={() => void personaOff()}>Turn off</button>}</div>
          )}
          {chat.memory?.length && chat.messages.length > 0 && memory.usable(chat) ? (
            <details class="persona-chip memory-chip small"><summary>Memory: <b>{chat.memory.length === 1 ? '1 note' : `${chat.memory.length} notes`}</b> sent with this chat</summary>
              <ul class="muted">{chat.memory.map((x) => <li key={x.id}>{x.text}</li>)}</ul>
              <button class="link" disabled={streaming} onClick={() => void leaveOutMemory()}>Leave them out from the next message on</button>
            </details>
          ) : null}
          {chat.messages.map((m, i) => (
            <div key={i} class={`msg ${m.role} ${found.msg === i ? 'found' : ''} ${pressed === i ? 'show-acts' : ''}`}>
              <h2 class="sr-only" tabIndex={-1}>{msgHeading(m, modelName)}</h2>
              {docsOf(m).map((d, k) => isRecord(d)
                ? <div key={'d' + k} class="doc stock-checked"><Icon name="check" size={14} />Checked with keldrin: {d.name.slice(6)} <span class="small muted">(keldrin's record went with this message, encrypted)</span></div>
                : d.name.startsWith('svag ') && d.text.startsWith('SVAG record for ') ? <div key={'d' + k} class="doc stock-checked"><Icon name="check" size={14} />Asked SVAG: {d.name.slice(5)} <span class="small muted">(SVAG's record went with this message, encrypted)</span></div>
                : <div key={'d' + k} class="doc"><Icon name="doc" size={14} />{d.name} <span class="small muted">({docSummary(d)}, read on this device, sent encrypted)</span></div>)}
              {imagesOf(m).map((x) => <figure key={x.sha256} class={`msg-image ${m.images ? 'of-many' : ''}`}><img src={dataUrl(x)} alt={`Attached image: ${x.name}`} width={x.w} height={x.h} loading="lazy" /><figcaption class="small muted">{x.name} · {x.w}×{x.h}, re-drawn on this device, sent encrypted</figcaption></figure>)}
              {m.role === 'user' && m.content && <div dir="auto" class={`user-text ${editing === i ? 'is-editing' : ''}`} {...longPress(i)}>{m.content}</div>}
              {m.role === 'assistant' && !m.alt && answer(m, i)}
              {m.role === 'assistant' && m.alt && (
                <div class="compare" role="group" aria-label="Two answers to compare">
                  {([[m, 'main'], [m.alt, 'alt']] as const).map(([x, col]) => (
                    <div key={col} class={`cmp-col ${col}`}>
                      <div class="cmp-head"><b role="heading" aria-level={3}>{modelName(x.model)}</b>{col === 'main' && <span class="small muted">follow-ups use this</span>}</div>
                      {answer(x, i, col)}
                    </div>
                  ))}
                </div>
              )}
              {m.role === 'user' && editing === undefined && ( /* there while answering too (off), so nothing above the reader moves when it ends */
                <div class="msg-actions">
                  {m.content && <button class="act" onClick={async () => { if (await copyChat(m.content)) setNote(answerCopiedNote('Message')); }} aria-label="Copy your message" title="Copy"><Icon name="copy" size={16} w={1.35} />{i === lastUserIndex(chat) && 'Copy'}</button>}
                  {i === lastUserIndex(chat)
                    ? <button class="act" disabled={streaming} onClick={startEdit} aria-label="Edit your last message"><Icon name="edit" size={16} w={1.35} />Edit</button>
                    : <button class="act" disabled={streaming} onClick={() => void editEarlier(i)} aria-label="Edit this message in a new chat" title="Edit in a new chat (this one stays as it is)"><Icon name="edit" size={16} w={1.35} /></button>}
                  {m.content && memory.usable(chat) && <button class="act remember" onClick={() => { setMemSeed({ text: memory.clean(m.content).slice(0, memory.MAX_TEXT), fromMessage: true, folder: list.find((l) => l.id === chat.id)?.folder }); setSheet('memory'); }} aria-label="Remember this message" title="Remember this (you edit and confirm the note first)"><Icon name="memory" size={16} w={1.35} /></button>}
                </div>
              )}
            </div>
          ))}
          {!answeringHere && chat.messages.at(-1)?.role === 'user' && (
            <div class="msg no-reply small muted">This message has no saved answer. <button class="link" disabled={streaming} onClick={regenerate}>Ask again</button></div>
          )}
        </section>
        {note && <div class="toast" role="status" onClick={() => setNote('')}>{note}</div>}
        <footer class={`composer ${dragging ? 'dragging' : ''} ${chat.messages.length === 0 ? 'on-empty' : ''}`}
          onDragEnter={(e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); setDragging(true); } }}
          onDragOver={(e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); }}
          onDragLeave={(e) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDragging(false); }}
          onDrop={(e) => { e.preventDefault(); setDragging(false); const f = [...(e.dataTransfer?.files ?? [])]; if (f.length) void attachAll(f); }}>
          {follow.away && chat.messages.length > 0 && <button class="to-end" onClick={follow.toEnd} aria-label="Go to the latest message" title="Go to the latest message"><Icon name="down" /></button>}
          {guard && <GuardPanel guard={guard} incognito={!!chat.incognito} demo={cfg.mode === 'demo'} shielded={shOn}
            onRedact={() => { const t = redact(draft, guard.msg); setDraft(t); setGuard(guard.doc.length ? { ...guard, msg: [] } : undefined); box.current?.focus(); setAnnounce('Removed from the message.'); }}
            onEdit={() => { const f = guard.msg[0]; setGuard(undefined); const el = box.current; if (el) { el.focus(); if (f) el.setSelectionRange(f.start, f.end); } }}
            onRemoveDoc={() => { const ids = guard.from?.map((d) => d.id); setDocs((l) => l.filter((d) => !ids?.includes(d.id))); setGuard(guard.msg.length ? { msg: guard.msg, doc: [] } : undefined); }}
            onSend={() => send(true)} />}
          {stockAsk && !guard && !streaming && <div class="guard stock-ask" role="group" aria-labelledby="stock-ask-h">
            <p class="guard-h" id="stock-ask-h"><Icon name="search" size={14} />Check stock tokens with keldrin?</p>
            <p>Your message names {nameList(stockAsk.map((h) => h.symbol))}, {stockAsk.length > 1 ? 'tokenized stocks' : 'a tokenized stock'} on Base. With keldrin's record (identity, onchain price, NAV, market hours) attached, the answer does not have to guess.</p>
            <p class="small muted">Only the token address is sent, through r0's relay to r0's server, which asks keldrin. Your message itself never goes to keldrin.</p>
            <div class="guard-actions">
              <button class="btn" onClick={() => { setStockMode('always'); void send(true, 'check'); }}>Always</button>
              <button class="btn ghost" onClick={() => void send(true, 'check')}>Only this time</button>
              <button class="btn ghost" onClick={() => { setStockMode('off'); setNote('Sent without keldrin. r0 will not ask again; Settings, Stock tokens, changes it.'); void send(true, 'skip'); }}>No</button>
            </div>
          </div>}
          {shPrev && shOn && <ShieldPanel text={draft} model={model} persona={chat.persona?.prompt} docText={docs.filter((d) => !d.wallet).map((d) => d.text).join('\n\n')} map={chat.shield ?? { entries: [] }} always={always} modelName={model?.name ?? 'the model'}
            canVerified={models.length > 0} incognito={!!chat.incognito}
            onChange={(m) => setChat((x) => ({ ...x, shield: m }))} onAlways={(t) => { void setHideList([...always, t]).then(setAlways).catch(() => setNote('Not saved on this device.')); }}
            onSend={() => { acceptPolicy(); void send(true); }} onEdit={() => { setShPrev(false); box.current?.focus(); }}
            onVerified={() => { const to = replacementFor(models, chat.model); setShPrev(false); if (to) { setChat((x) => ({ ...x, model: to.id })); setNote(`Switched to ${to.name}, a Verified model. Press Send again.`); } box.current?.focus(); }} />}
          {/* APP-look rule 7: one notice above the box. All are drawn in this order (what stops sending, what costs
              money, the rest) and CSS shows only the first one there is; the others wait. */}
          <div class="notices">
            {offline ? <div class="chip notice offline" role="status"><span>{OFFLINE}</span></div> : offlineMsg && offlineMsg !== OFFLINE && <div class="chip notice" role="status"><span>{offlineMsg}</span></div>}
            {unsaved.length > 0 && !streaming && <div class="chip notice unsaved" role="alert"><span>{unsaved.length === 1 ? `"${unsaved[0].chat.title}" is` : `${unsaved.length} chats are`} not saved. {unsaved[0].why.replace(/[.\s]*$/, '.')} The newest messages exist only in this tab. Delete old chats or free some space, then save again.
              {' '}<button class="link" onClick={saveAgain}>Save again</button>{unsaved[0].chat.id !== chat.id && <> <button class="link" onClick={() => { if (leaveOk()) setChat(unsaved[0].chat); }}>Open</button></>}</span></div>}
            {booted && bal === 0 && !streaming && (freeWait && !freeRefused
              ? <div class="chip notice short" role="status"><span>{FREE_WAIT_NOTE}</span><button class="link" onClick={() => { void settleRef.current().catch(() => {}); }}>Try now</button></div>
              : <div class="chip notice short" role="status"><span>{freeRefused === 'all' ? ALL_FREE_NOTE : freeRefused ? SHARED_FREE_NOTE : 'You are out of credits.'}</span><button class="link" onClick={() => setSheet('credits')}>Get free or test credits</button></div>)}
            {shOn && !invited && !inTrial(cfg, chat.model) && (() => { const to = closestTrial(cfg, chat.model); return <div class="chip notice sh-locked" role="status"><span>{model?.name ?? 'This model'} is invite only.</span>{to && <button class="link" onClick={() => { setChat((x) => ({ ...x, model: to.id })); setNote(''); box.current?.focus(); }}>Switch to {to.name} (free trial)</button>}</div>; })()}
            {!streaming && tooLong && <div class="chip notice long-chip" role="status"><span>This is about {Math.round(tokens / 1000)}k tokens. {curModel!.name} reads {contextLabel(curModel!.context)} at once, so it will probably refuse. Pick a model with a larger context, or start a new chat.</span></div>}
            {imgElse && <ImagesElsewhere cfg={cfg} to={imgCand} same={!!imgCand && !!curModel && sameModelKey(imgCand) === sameModelKey(curModel)} v={imgCand && vmap[imgCand.id]} busy={imgBusy}
              name={curModel?.name ?? 'This model'} n={heldPics.length || imgs.length} held={heldPics.length > 0}
              onClose={() => { setHeldPics([]); setImgElseOff(true); box.current?.focus(); }} onSwitch={() => { setChat((x) => ({ ...x, model: imgCand!.id })); setCompare(false); box.current?.focus(); }} />}
            {webElse && !curModel?.webSearch && <SearchElsewhere cfg={cfg} to={webCand} same={!!webCand && !!curModel && sameModelKey(webCand) === sameModelKey(curModel)} v={webCand && vmap[webCand.id]} busy={webBusy} name={curModel?.name ?? 'This model'}
              onClose={() => setWebElse(false)} onSwitch={() => { setChat((x) => ({ ...x, model: webCand!.id })); setWebElse(false); setWeb(true); setCompare(false); }} />}
            <PageWarning />
            {booted && !streaming && isLow(bal, (models.find((m) => m.id === chat.model)?.credits ?? 1) + (cmpModel ? models.find((m) => m.id === cmpModel)?.credits ?? 0 : 0)) && <div class="chip notice low short" role="status"><span>{bal} credit{bal === 1 ? '' : 's'} left.</span><button class="link" onClick={() => setSheet('credits')}>Credits</button></div>}
            {webOn && curModel && <SearchNotice model={curModel} balance={bal} onOff={() => { setWeb(false); box.current?.focus(); }} />}
            {moved?.chat === chat.id && !streaming && <div class="chip notice moved-chip" role="status"><span>{moved.from.split('/').pop()} is not offered right now, so this chat continues with {modelName(moved.to)} ({curModel?.credits} credit{curModel?.credits === 1 ? '' : 's'} per message). You can pick another model at the top.</span><button class="x" onClick={() => setMoved(undefined)} aria-label="Dismiss"><Icon name="close" size={14} /></button></div>}
            {noNew?.chat === chat.id && !streaming && <div class="chip notice kept-chip"><span>{noNew.error ? <>No new answer: {noNew.error.replace(/[.\s]*$/, '.')}{errorDoc(noNew.error) && <> <DocLink href={errorDoc(noNew.error)} what="why this message was not sent" /></>}</> : 'Stopped before any text arrived.'} Your earlier answer is kept{noNew.edit ? '; your edited text is back in the box' : ''}.</span><button class="x" onClick={() => setNoNew(undefined)} aria-label="Dismiss"><Icon name="close" size={14} /></button></div>}
            {streaming && live.current && !answeringHere && <div class="chip notice live-chip"><span>Still answering in "{list.find((x) => x.id === live.current!.id)?.title ?? 'another chat'}".</span><button class="link" onClick={() => open(live.current!.id)}>Open</button></div>}
            {!streaming && <StockChips cfg={cfg} draft={draft} attached={docs.filter((d) => d.wallet && d.name.startsWith('stock ')).map((d) => d.name.slice(6))} disabled={isShielded(cfg, chat.model)}
              onAttach={(r) => { const ok = attachReport(r); if (ok) setAnnounce(`keldrin's record for ${r.name.slice(6)} is attached to your message.`); return ok; }} onNote={setNote} />}
            {!streaming && <SvagChip cfg={cfg} draft={draft} attached={docs.filter((d) => d.wallet && d.name.startsWith('svag ')).map((d) => d.name)} disabled={isShielded(cfg, chat.model)}
              onAttach={(r) => { const ok = attachReport(r); if (ok) setAnnounce(`SVAG's record for ${r.name.slice(5)} is attached to your message.`); return ok; }} onNote={setNote} />}
            {!streaming && <SwapChip draft={draft} untyped={untyped} mainnet={!!cfg?.tradeMainnet} onOpen={(i, n) => { setSwapIntent(i); setSwapNote(n); setSheet('swap'); }} />}
            {stockBusy && !streaming && !againHits.length && <div class="chip notice short stock-busy" role="status"><span>Checking {stockBusy} with keldrin…</span></div>}
            {shSent && shOn && !shPrev && <div class="chip notice short sh-sent" role="status"><span>{shSent.line}</span> · <button class="link" aria-expanded={!!shSent.open} onClick={() => setShSent({ ...shSent, open: !shSent.open })}>{shSent.open ? 'Hide' : 'View'}</button>{shSent.open && <span class="sh-sent-text small">As sent: <span class="mono">{shSent.text}</span></span>}</div>}
            <PinnedUpdate cfg={cfg} />
            {homeTip && ia && inApp && !ia.dismissed() && !streaming && <div class="chip notice inapp-tip" role="status"><ia.InAppNote x={inApp} copy={writeClip} /><button class="x" onClick={() => { ia.dismiss(); setHomeTip(false); }} aria-label="Dismiss"><Icon name="close" size={14} /></button></div>}
            {homeTip && homeTipDevice && !inApp && !homeTipDismissed() && !streaming && <div class="chip notice home-tip" role="status"><span>{homeTipText(homeTipDevice)}</span><button class="x" onClick={() => { dismissHomeTip(); setHomeTip(false); }} aria-label="Dismiss"><Icon name="close" size={14} /></button></div>}
            {pvNote && <div class="chip notice preview-note" role="status"><span>{pvNote}</span><button class="link" onClick={() => setPvNote(undefined)}>OK</button></div>}
          </div>
          <VoicePanel v={voice} />
          {imgTool && imageModel(cfg) && <ImagePanel key={chat.id} chat={chat.id} cfg={cfg} incognito={!!chat.incognito} disabled={streaming} onSpent={() => { void credits.spendable(cfg).then(setBal); }} onClose={() => setImgTool(false)} />}
          <div class="box">
            {/* APP-look: the one file input, always here (Tools > File is its label; dropped files go the same way) */}
            <input id="r0-file" type="file" multiple accept={fileAccept} onChange={(e) => { setTools(false); void pickFile(e); }} class="sr-only" tabIndex={-1} aria-hidden="true" aria-label="Attach files" title={fileTitle} />
            {dragging && <div class="drop-hint" aria-hidden="true">Drop a document{curModel?.images ? ' or an image' : ''}. It is read on this device.</div>}
            <div class="box-chips">
              {editing !== undefined && <div class="chip editing-chip"><span><Icon name="edit" size={14} />Editing your last message. Sending replaces it and its answer.</span><button class="x" onClick={cancelEdit} aria-label="Cancel editing"><Icon name="close" size={14} /></button></div>}
              <ImageChips imgs={imgs} model={curModel} shielded={shOn} onRemove={(x) => { setImgs((l) => l.filter((y) => y !== x)); box.current?.focus(); }} />
              {audio && (() => { const am = audioModel(cfg); return (
                <div class="chip doc-chip audio-chip">
                  <span><Icon name="mic" size={14} /><span><b>{audio.name}</b> <span class="muted">· {sizeText(audio.bytes.length)}</span><br />
                    <span class="small muted">Turns speech into text in the message box, where you can read and edit it before sending. {am ? `${am.name} at ${providerName(cfg, am.provider)}, ${nCredits(am.credits)}. ` : ''}{am?.provider.startsWith('r0-demo') ? 'Demo mode: a simulator on r0\'s server answers with a canned text and could read the file. Do not use real recordings.' : 'The file is encrypted on this device to the provider\'s checked enclave; r0 cannot hear it.'}</span></span></span>
                  <button class="btn small" disabled={!am || audio.busy || streaming} onClick={async () => {
                    if (!am) return;
                    setAudio({ ...audio, busy: true }); setNote('');
                    try {
                      const r = await transcribe(cfg, am, audio, { incognito: !!chat.incognito });
                      setDraft((d) => (d.trim() ? d.replace(/\s+$/, '') + '\n\n' : '') + r.text); setUntyped(true);
                      setAudio(undefined); void credits.spendable(cfg).then(setBal);
                      setAnnounce('Transcript added to the message box.'); box.current?.focus();
                    } catch (x: any) { setAudio({ ...audio, busy: false }); setNote(x.message); void credits.spendable(cfg).then(setBal); }
                  }}>{audio.busy ? 'Transcribing…' : 'Transcribe'}</button>
                  <button class="x" onClick={() => setAudio(undefined)} aria-label="Remove audio file" disabled={audio.busy}><Icon name="close" size={14} /></button>
                </div>); })()}
              <DocChips docs={docs} shielded={shOn} reading={nameList(reading)} onStop={stopReading} onChange={setDocs} />
            </div>
            <textarea ref={box} rows={1} dir="auto" {...tf} enterkeyhint={touchKeyboardOnly() ? 'enter' : 'send'} value={draft} aria-describedby={guard ? 'guard-msg' : undefined} onPaste={pasteClean} aria-label="Message" aria-keyshortcuts="/" placeholder={s.cls === 'bad' && !shOn ? 'Enclave not verified: sending blocked' : 'Message'} onInput={(e) => { setDraft((e.target as HTMLTextAreaElement).value); setGuard(undefined); setStockAsk(undefined); }}
              onKeyDown={(e) => {
                if (sendEnter(e)) { e.preventDefault(); send(); }
                else if (e.key === 'ArrowUp' && !draft && editing === undefined) { e.preventDefault(); startEdit(); }
              }} />
            <div class="box-row">
              <button ref={plusRef} class="plus" onClick={() => setTools(!tools)} aria-label="Tools and files" aria-haspopup="dialog" aria-expanded={tools}><Icon name="plus" size={22} w={1.35} /></button>
              <div class="tool-chips" role="group" aria-label="Tools that are on">{toolChips}</div>
              <VoiceButton v={voice} disabled={streaming} />
              {streaming ? <button class="send stop" onClick={() => { abort.current?.abort(); toBox(); }} aria-label="Stop"><Icon name="stop" size={18} /></button>
                : <button class={`send ${canSend ? 'ready' : ''}`} onClick={() => send()} disabled={!canSend} aria-label="Send"><Icon name="send" size={22} w={1.6} /></button>}
            </div>
            {tools && toolsEl}
          </div>
        </footer>
      </main>
      {sheet === 'share' && <Sheet title="Share answer" onClose={() => { setSheet(''); setShareOf(undefined); }}><LazyShare receipt={shareOf} onCopy={copyChat} /></Sheet>}
      {sheet === 'verify' && <CheckedSheet col={wide ? SideCol : undefined} modelName={curModel?.name ?? shModels.find((m) => m.id === chat.model)?.name ?? chat.model} shielded={isShielded(cfg, chat.model)} reader={isShielded(cfg, chat.model) ? (shModels.find((m) => m.id === chat.model)?.family || providerName(cfg, shModels.find((m) => m.id === chat.model)?.provider ?? '')) : undefined}
        v={v} cfg={cfg} busy={vBusy} onReverify={() => doVerify(true)} same={curModel ? sameCount(curModel) : 1} onClose={() => setSheet('')} incognito={chat.incognito} onReceipt={openLastReceipt} />}
      {sheet === 'account' && <Account onClose={() => setSheet('')} onCredits={() => setSheet('credits')} main2On={!!cfg.main2?.key} />}
      {sheet === 'credits' && <Credits cfg={cfg} bal={bal} onChange={refresh} modelName={modelName} onAccount={() => setSheet('account')} onClose={() => setSheet('')} model={curModel} names={allNames} />}
      {sheet === 'settings' && <Settings onClose={() => setSheet('')} cfg={cfg} joinSync={joinSync} onLock={lockNow} onDeletedAll={() => setUnsaved([])} onPanic={onPanic} onPersonas={() => setSheet('personas')} onMemory={() => { setMemSeed(undefined); setSheet('memory'); }} onConnections={() => setSheet('connections')} onChanged={async () => { abort.current?.abort(); await refresh(); setChat(chats.newChat(chat.model)); }} onBalance={() => void refresh()} onSynced={showSynced} />}
      {sheet === 'folder' && folderEdit && <Sheet title={`Folder ${folderEdit.name}`} onClose={() => setSheet('')}><FolderSheet folder={folderEdit} onDone={async (saved) => { setSheet(''); if (saved) { await refresh(); setNote('Folder instructions saved.'); } }} /></Sheet>}
      {sheet === 'connections' && <Sheet title="Connected assistants" onClose={() => setSheet('')}><ConnectionsSheet cfg={cfg} onChange={refresh} /></Sheet>}
      {sheet === 'memory' && <Sheet title="Memory" onClose={() => { setSheet(''); setMemSeed(undefined); }}><MemorySheet seed={memSeed} onChanged={loadMemCount} /></Sheet>}
      {sheet === 'personas' && <Sheet title="Personas" onClose={() => setSheet('')}><PersonasSheet list={plist} current={chat.persona?.id} onChanged={loadPersonas}
        onUse={(p) => { if (!leaveOk()) return; const c = chats.newChat(chat.model); if (chat.incognito) c.incognito = true; c.persona = personas.forChat(p); setChat(c); setSheet(''); setNote(`New chat with ${p.name}.`); }} /></Sheet>}
      {sheet === 'wallet' && <WalletSheet onClose={() => setSheet('')} cfg={cfg} shielded={isShielded(cfg, chat.model)} onAttach={(r) => {
        if (!attachReport(r)) { setSheet(''); return; }
        if (!draft.trim()) setDraft(r.kind === 'tx' ? TX_QUESTION : r.kind === 'token' ? TOKEN_QUESTION : r.kind === 'approvals' ? APPROVALS_QUESTION : r.kind === 'stock' ? STOCK_QUESTION : WALLET_QUESTION);
        setSheet(''); setAnnounce(r.kind === 'tx' ? 'Transaction check attached.' : r.kind === 'token' ? 'Token check attached.' : r.kind === 'approvals' ? 'Approvals attached.' : r.kind === 'stock' ? 'Stock data attached.' : 'Wallet report attached.');
        requestAnimationFrame(() => box.current?.focus()); // after the sheet gave focus back to the Wallet button
      }} />}
      {sheet === 'swap' && swapIntent && <Sheet title={swapIntent.net === 'base' ? 'Swap on Base' : 'Swap (test network)'} onClose={() => setSheet('')}><SwapSheet cfg={cfg} intent={swapIntent} note={swapNote} onAccount={() => setSheet('account')} onExplain={(r) => {
        if (!attachReport(r)) { setSheet(''); return; }
        setDraft(TX_QUESTION); setSheet(''); setAnnounce('Swap check attached.');
        requestAnimationFrame(() => box.current?.focus());
      }} /></Sheet>}
      {sheet === 'keys' && <Sheet title="Keyboard shortcuts" onClose={() => setSheet('')}><Keys /></Sheet>}
      {sheet === 'receipt' && receipt && (wide
        ? <ReceiptCol onClose={() => setSheet('')}><ReceiptView key={receipt.core.partsHash ?? receiptNonce} r={receipt} nonce={receiptNonce} m={receiptMsg} cfg={cfg} /></ReceiptCol>
        : <Sheet title="Answer receipt" onClose={() => setSheet('')}><ReceiptView r={receipt} nonce={receiptNonce} m={receiptMsg} cfg={cfg} /></Sheet>)}
      {sheet === 'noreceipt' && noRcpt && <Sheet title="No receipt" onClose={() => setSheet('')}>
        <p class="sh-note"><ShBadge /> {SHIELDED_LINE} Personal data found on this device was swapped for placeholders before sending. {noRcpt.shieldRecord ? 'Sent sealed through r0\'s forwarder enclave; no hardware check of the model and no Verified receipt.' : 'No hardware check and no receipt for this answer.'}</p>
        {noRcpt.shieldRecord && <LazyRecord r={noRcpt.shieldRecord} />}
      </Sheet>}
    </div>
  );
}

// U-starter: this one is answered by the app (HowKnowCard), never sent to the model.
const HOW_KNOW = 'Explain how you know which model answered me';
const STARTERS = [
  HOW_KNOW,
  'Summarize a document (add it with +)',
  'Review this code for bugs: ',
  'Rewrite this email to sound friendlier: ',
];

const TTL_WORDS: Record<Exclude<chats.Ttl, null>, string> = { '1h': '1 hour', '1d': '1 day', '1w': '1 week' };
/** "3 hours ago", "2 days ago" */
function ago(iso: string) {
  const h = Math.max(0, Date.now() - Date.parse(iso)) / 3600_000;
  const [n, u] = h >= 48 ? [Math.floor(h / 24), 'day'] : h >= 1 ? [Math.floor(h), 'hour'] : [Math.max(1, Math.floor(h * 60)), 'minute'];
  return `${n} ${u}${n === 1 ? '' : 's'} ago`;
}
function timeLeft(iso: string) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return 'now';
  const h = ms / 3600_000;
  return h >= 24 ? `${Math.round(h / 24)}d` : h >= 1 ? `${Math.round(h)}h` : `${Math.max(1, Math.round(ms / 60_000))}m`;
}

/** APP-look correction 2: the receipt opens with three sentences, each only when it is true for this answer (else
 *  today's words of that check), then who answered, where it is stored and its fingerprint, then "Check it yourself".
 *  Everything that was here before stands behind Details, unchanged. */
function receiptSentences(m: chats.Msg | undefined, rc: Check[] | undefined): { ok: boolean; text: string }[] {
  if (!m) return [];
  const rows = messageRows(m, rc);
  const row = (id: string) => rows.find((x) => x.id === id);
  const machine = ['measurement', 'hardware', 'code', 'nvidia', 'engine'].map(row).filter(Boolean) as ReturnType<typeof messageRows>;
  const notMachine = machine.find((x) => x.status !== 'pass');
  const enc = row('encryption'), rec = row('receipt'), sig = row('signature');
  const recOk = rec?.status === 'pass' && sig?.status !== 'fail' && sig?.status !== 'warn';
  return [
    m.verify?.state === 'verified' && !notMachine && row('measurement')?.status === 'pass' ? { ok: true, text: 'The machine proved itself before your message left.' } : { ok: false, text: (notMachine ?? row('model'))?.sentence ?? '' },
    enc?.status === 'pass' ? { ok: true, text: 'r0 carried it and couldn’t read it.' } : { ok: false, text: enc?.sentence ?? '' },
    recOk ? { ok: true, text: 'This answer hasn’t been changed since.' } : { ok: false, text: (rec?.status !== 'pass' ? rec : sig)?.sentence ?? '' },
  ].filter((x) => x.text);
}

function ReceiptView({ r, nonce, m, cfg }: { r: Receipt; nonce?: string; m?: chats.Msg; cfg?: Config }) {
  const [rc, setRc] = useState<Check[]>();
  useEffect(() => { if (cfg) import('../lib/receiptVerify.ts').then((x) => x.verifyReceiptLocal(r, cfg.receiptSigner, cfg.receiptPqKeyId)).then(setRc).catch(() => setRc([])); }, [r.receiptHash]);
  const [more, setMore] = useState(false);
  const [base, setBase] = useState<AnchorOutcome | 'busy'>();
  // REVIEW-B: where the receipt is, without a tap: from r0's public lists only. While it waits, looked at again every
  // 10 s for at most 10 minutes, only while the tab is visible.
  const [listed, setListed] = useState<import('../lib/receiptBase.ts').ListState>();
  const [listLine, setListLine] = useState<string>();
  useEffect(() => {
    let stop: (() => void) | undefined, gone = false;
    void (async () => {
      const [{ receiptListState }, { listWords }, { watchUntil }] = await Promise.all([import('../lib/receiptVerify.ts'), import('../lib/receiptBase.ts'), import('../../../attest/src/anchorWatch.ts')]);
      if (gone) return;
      const show = (s: import('../lib/receiptBase.ts').ListState) => { setListed(s); setListLine(listWords(s)); };
      const w = watchUntil({
        poll: () => receiptListState(r).catch(() => ({ state: 'unknown' as const })),
        done: (s) => s.state !== 'pending',
        onResult: show,
        onExpire: () => setListLine(undefined),
        visible: () => document.visibilityState !== 'hidden',
        onVisibility: (cb) => { document.addEventListener('visibilitychange', cb); return () => document.removeEventListener('visibilitychange', cb); },
      });
      stop = w.stop;
    })();
    return () => { gone = true; stop?.(); };
  }, [r.receiptHash]);
  const ask = async (): Promise<AnchorOutcome> => {
    const { checkOnBase } = await import('../lib/receiptVerify.ts');
    try { return await checkOnBase(r); } catch (e: any) { return { state: 'unknown', why: String(e?.message ?? e).slice(0, 80) }; }
  };
  const onBase = async () => { setBase('busy'); setBase(await ask()); };
  // X2: a file saved after its batch was anchored carries the proof. Waiting for it never holds up the download.
  const save = async (name: string, make: (x: Receipt) => unknown, indent?: number) => {
    let x = r;
    if (!r.core.demo && !r.anchor) {
      const o = base && base !== 'busy' ? base : await Promise.race([ask(), new Promise<undefined>((ok) => setTimeout(() => ok(undefined), 4000))]);
      if (o?.state === 'anchored') x = { ...r, anchor: o.proof };
    }
    download(name, new Blob([JSON.stringify(make(x), null, indent)], { type: 'application/json' }));
  };
  const share = shareableReceipt;
  const words = base && base !== 'busy' ? anchorWords(base) : undefined;
  // REVIEW-A: undefined while loading, null when this device no longer keeps the evidence (newest 20 checks only)
  const [ev, setEv] = useState<Evidence | null>();
  useEffect(() => { if (nonce) loadEvidence(nonce).then((e) => setEv(e ?? null)).catch(() => setEv(null)); else setEv(null); }, [nonce]);
  const name = `r0-proof-${r.receiptHash.slice(2, 10)}`;
  const small = `r0-receipt-${r.receiptHash.slice(2, 10)}`;
  const said = receiptSentences(m, rc);
  const checkHref = receiptLink(base && base !== 'busy' && base.state === 'anchored' && !r.anchor ? { ...r, anchor: base.proof } : r);
  const stored = base && base !== 'busy' && base.state === 'anchored' ? words?.title : listLine ?? (r.core.demo ? 'Not stored: a demo receipt' : base === 'busy' ? 'Checking Base…' : 'Not checked yet');
  return (
    <div class="rcpt">
      {said.length > 0 && <ul class="rcpt-says" aria-label="What this receipt shows">
        {said.map((x) => <li key={x.text} class={x.ok ? 'k-ok' : 'k-note'}>{x.ok ? <Icon name="check" size={20} label="Yes:" /> : <span class="ck-ring" aria-hidden="true" />}<span>{x.text}</span></li>)}
      </ul>}
      <dl class="rcpt-kv">
        <div><dt>Answered by</dt><dd>{r.core.model}{r.core.demo ? ' (demo)' : ''}</dd></div>
        <div><dt>Stored on Base</dt><dd>{stored}</dd></div>
        <div><dt>Fingerprint</dt><dd class="mono">{r.receiptHash}</dd></div>
      </dl>
      <a class="btn rcpt-go" href={checkHref} target="_blank" rel="noopener noreferrer">Check it yourself</a>
      <button class="srow rcpt-more" aria-expanded={more} onClick={() => setMore(!more)}><span>Details</span><Icon name={more ? 'up' : 'down'} size={18} /></button>
      {more && <div class="rcpt-details">
      <p>{RECEIPT_WORDS}</p>
      <dl class="kv">
        <dt>Model</dt><dd>{r.core.model}{r.core.demo ? ' (demo)' : ''}</dd>
        <dt>Enclave measurement</dt><dd class="mono">{r.core.measurement}</dd>
        <dt>Answered</dt><dd>{localDateTime(r.core.answeredAt)}</dd>
        <dt>Receipt hash</dt><dd class="mono">{r.receiptHash}</dd>
        <dt>Enclave signature</dt><dd>{r.core.enclaveSig ? 'yes' : 'no'}</dd>
      </dl>
      <div class="on-base" role="status">
        {words && base !== 'busy' && base && <p class={`callout ${base.state === 'anchored' ? 'ok' : base.state === 'mismatch' ? 'bad' : ''}`}><b>{words.title}</b><br />{words.text}{base.state === 'anchored' && base.proof.tx && <> <a href={explorerTx(base.chainId, base.proof.tx)} target="_blank" rel="noopener noreferrer">Open on Basescan</a></>}</p>}
        {base === 'busy' && <p class="small muted">Checking Base…</p>}
        {!base && listLine && listed && <p class={`callout list-state ${listed.state === 'listed' ? 'ok' : ''}`}><b>{listLine}</b>
          {listed.state === 'listed' && explorerTx(listed.chainId, listed.tx) && <> <a href={explorerTx(listed.chainId, listed.tx)} target="_blank" rel="noopener noreferrer">Transaction on Basescan</a></>}
          <br /><span class="small muted">From r0's public list of all batches, the same for everyone, so r0 is not told which receipt you opened. {listed.state === 'listed' ? 'Check on Base reads it from the contract itself.' : 'This line changes by itself once it is there.'}</span></p>}
      </div>
      {(!base || (base !== 'busy' && base.state !== 'anchored')) && <button class="btn ghost" onClick={onBase}>{base ? 'Check again' : 'Check on Base'}</button>}
      <a class="btn ghost" href={checkHref} target="_blank" rel="noopener noreferrer">Check on proof.r0.computer</a>
      <p class="small muted">Opens r0's public checker with the shareable receipt in the link (hashes only, no chat text; the part after # never reaches a server). No file to save or pick.</p>
      {ev && <div class="proof">
        <h3>Full proof</h3>
        <p class="small">{FULL_PROOF_WORDS}</p>
        <button class="btn" onClick={() => save(`${name}.json`, (x) => makeBundle(x, ev))}>Download full proof with conversation (private)</button>
        <button class="btn ghost" onClick={() => save(`${name}-hashes.json`, (x) => makeBundle(share(x), ev))}>Download full proof, shareable (no chat text)</button>
      </div>}
      {ev === null && !r.core.demo && <p class="small callout" role="note">{EVIDENCE_GONE}</p>}
      <div class="receipt-only">
        {ev && <h3>Receipt only</h3>}
        {ev && <p class="small muted">The small file, without the hardware evidence: it relies on r0 for the link to a checked machine.</p>}
        <button class={ev ? 'btn ghost' : 'btn'} onClick={() => save(`${small}.json`, (x) => x, 2)}>Download receipt with conversation (private)</button>
        <button class="btn ghost" onClick={() => save(`${small}-hashes.json`, share, 2)}>Download receipt, shareable (hashes only)</button>
      </div>
      <p class="small muted">Once its batch is stored on Base (usually within a minute), a downloaded file also carries the proof of that, so anyone can check it at <a href="https://proof.r0.computer/check" target="_blank" rel="noopener noreferrer">proof.r0.computer/check</a>.</p>
      <p class="small"><a href="#/verify">Open the verify page</a> to check any receipt, or check a downloaded one from a terminal with the <a href="https://docs.r0.computer/cli.html" target="_blank" rel="noopener noreferrer">r0 command line</a>: <code>node r0.mjs verify receipt.json</code></p>
      </div>}
    </div>
  );
}

function Keys() {
  return (
    <table class="keys">
      <tbody>
        {SHORTCUTS.map((k) => (
          <tr key={k.action}><td>{display(k.keys).split('+').map((p, i) => <><span class="plus">{i ? '+' : ''}</span><kbd>{p}</kbd></>)}</td><td>{k.label}{k.when && <span class="muted small"> ({k.when})</span>}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

/** U-print: shown only on paper (and in a saved PDF): which chat this is. The rest of the page is the chat itself. */
function PrintHead({ title, createdAt, incognito }: { title: string; createdAt: string; incognito: boolean }) {
  const day = /^\d{4}-\d{2}-\d{2}/.test(createdAt) ? createdAt.slice(0, 10) : '';
  // the title is drawn from data-title by CSS, so the chat's name is not in the page text twice (find, tests)
  return <header class="print-head">
    <div class="print-title" data-title={title} dir={dirOf(title) ?? 'ltr'} />
    <p class="small muted">Printed from r0{day ? `, chat started ${day}` : ''}{incognito ? ', incognito (not saved on the device)' : ''}. Each answer shows the result of r0's checks as saved on that device. This copy is not encrypted.</p>
  </header>;
}

function answerCopiedNote(what = 'Answer'): string {
  return what + ' copied. The clipboard is outside r0\'s protection: other apps, clipboard history and clipboard sync can read it.' + (clipClearOn() ? ' r0 will try to clear it in one minute (see Settings for when it can).' : '');
}

/** The model's reasoning (item 70): collapsed, plain text (never parsed as markdown or HTML). */
function Reasoning({ text, thinking }: { text: string; thinking?: boolean }) {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return (
    <details class="reasoning">
      <summary>{thinking ? 'Thinking…' : 'Reasoning'} ({words.toLocaleString('en-US')} {words === 1 ? 'word' : 'words'})</summary>
      <div class="reasoning-text" tabIndex={0} aria-label="Reasoning text">{text.trim()}</div>
    </details>
  );
}

export const short = (h: string) => h.slice(0, 16) + '…';

export function WaitingInfo({ w }: { w: WaitingBuild }) {
  return (
    <div class="pin-waiting" role="status">
      <p><b>{w.ok ? 'A new app version is ready.' : 'A new app version is waiting, and this browser keeps the current one.'}</b>{' '}
        Build root <code>{short(w.root || 'unknown')}</code>{w.commit ? <> from commit <code>{w.commit.slice(0, 12)}</code></> : null}: {w.detail}.</p>
      {w.ok && <button class="btn" onClick={() => useWaiting(w.worker).catch((e) => alert(String(e?.message ?? e)))}>Use the new version</button>}
    </div>
  );
}

/** While pinned, checks once (a minute after start) for a build waiting behind this one and says what it found. */
function PinnedUpdate({ cfg }: { cfg?: Config }) {
  const [w, setW] = useState<WaitingBuild>();
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    if (!cfg) return;
    const t = setTimeout(async () => { try { if (await pinned()) setW(await waitingBuild(cfg)); } catch { /* no worker */ } }, Number(localStorage.getItem('r0-pin-delay-ms') ?? 60_000));
    return () => clearTimeout(t);
  }, [cfg]);
  if (!w || hidden) return null;
  return <div class="pin-bar"><WaitingInfo w={w} /><button class="link" onClick={() => setHidden(true)}>Not now</button></div>;
}

function Wiped({ w }: { w?: { removed: string[]; syncLeft?: boolean; elsewhere?: boolean; dbBlocked?: boolean; shredLeft?: boolean } }) {
  const server = w?.elsewhere ? 'The erase was started in another r0 tab; that tab shows what happened to the synced copy, if sync was on.'
    : w?.syncLeft
    ? "r0 keeps no readable copy. Sync was on, but r0's server did not confirm deleting the encrypted synced copy in time: it stays until a device with the sync code deletes it, or until nobody uses it for 90 days."
    : w?.removed.includes('synced copy') ? "r0 keeps no readable copy, and the encrypted synced copy on r0's server was deleted too. A device that still has sync on will upload its chats again: turn sync off there as well." : "r0's servers had no copy.";
  return (
    <div class="onboard">
      <Brand as="h1" size={28} />
      <p class="lead">Erased.</p>
      <p>Chats, folders, credits, receipts, the vault key, the offline app copy and r0's settings are gone from this device. {server}</p>
      {w?.shredLeft && <p class="small">The browser did not delete the vault's key file. Clear this site's data in the browser settings to remove it.</p>}
      {w?.dbBlocked && <p class="small">The vault's records were cleared, but another open r0 tab kept the empty database from being deleted. Close the other r0 tabs so it can be deleted too.</p>}
      <p class="small muted">Your browser's own history may still list this site. Close this tab when you are done.</p>
      <button class="btn" onClick={() => location.replace('/')}>Start again</button>
    </div>
  );
}

/** S1-ux: the free-trial Shielded model closest to `id`: the same maker first, then the nearest price. */
export function closestTrial(cfg: Config, id: string): Model | undefined {
  const all = cfg.shielded?.models ?? [], cur = all.find((m) => m.id === id);
  const ok = all.filter((m) => inTrial(cfg, m.id));
  const score = (m: Model) => (cur && m.family === cur.family ? 0 : 1e6) + Math.abs(m.credits - (cur?.credits ?? 0));
  return [...ok].sort((a, b) => score(a) - score(b))[0];
}

/** PHALA-shield: the Shielded record box, loaded only when an answer has one (first-load budget). */
// APP-rest 7: the share window loads on the first Share (first-load code budget)
let ShareBox: typeof import('./Share.tsx').ShareSheet | undefined;
function LazyShare(p: Parameters<typeof import('./Share.tsx').ShareSheet>[0]) {
  const [, setReady] = useState(false);
  useEffect(() => { if (!ShareBox) void import('./Share.tsx').then((x) => { ShareBox = x.ShareSheet; setReady(true); }); }, []);
  return ShareBox ? <ShareBox {...p} /> : <p role="status" class="small muted">Loading…</p>;
}
let RecordBox: typeof import('./ShieldRecord.tsx').ShieldRecordBox | undefined;
function LazyRecord({ r }: { r: NonNullable<chats.Msg['shieldRecord']> }) {
  const [, setReady] = useState(!!RecordBox);
  useEffect(() => { if (!RecordBox) void import('./ShieldRecord.tsx').then((x) => { RecordBox = x.ShieldRecordBox; setReady(true); }); }, []);
  return RecordBox ? <RecordBox r={r} Icon={Icon} /> : null;
}

/** APP-look: Settings and Credits load when they open (first-load budget); "Loading…" until then, the same words as
 *  the wallet tools when the code cannot be fetched. */
function lazyBody<P extends { onClose: () => void }>(what: string, load: () => Promise<(p: P) => any>) {
  let loaded: ((p: P) => any) | undefined;
  return function LazyBody(props: P) {
    const [C, setC] = useState(() => loaded);
    const [failed, setFailed] = useState<'updated' | 'offline'>();
    useEffect(() => { if (!C) load().then((c) => { loaded = c; setC(() => c); }).catch(async () => setFailed(await whyNotLoaded())); }, []);
    if (C) return <C {...props} />;
    return <Sheet title={what} size="mid" onClose={props.onClose}><p class="small muted" role="status">{failed === 'updated' ? STALE_UPDATED : failed ? `${what} could not be loaded. Check the connection and try again.` : 'Loading…'}</p></Sheet>;
  };
}
const Settings = lazyBody<Parameters<typeof import('./Settings.tsx').Settings>[0]>('Settings', () => import('./Settings.tsx').then((m) => m.Settings as any));
const Credits = lazyBody<Parameters<typeof import('./Credits.tsx').Credits>[0]>('Credits', () => import('./Credits.tsx').then((m) => m.Credits as any));

/** NIGHT-1am: the wallet sheet (report, approvals, send, revoke) loads when it opens: its code was 7 KB of the chat's
 *  first load, which every visitor downloads. */
type WalletSheetProps = Parameters<typeof import('./WalletInsight.tsx').WalletSheet>[0];
let WalletBox: typeof import('./WalletInsight.tsx').WalletSheet | undefined;
function WalletSheet(p: WalletSheetProps) {
  const [failed, setFailed] = useState<'updated' | 'offline'>();
  const [, setReady] = useState(!!WalletBox);
  useEffect(() => { if (!WalletBox) import('./WalletInsight.tsx').then((x) => { WalletBox = x.WalletSheet; setReady(true); }).catch(async () => setFailed(await whyNotLoaded())); }, []);
  if (WalletBox) return <WalletBox {...p} />;
  return <Sheet title="Wallet" onClose={p.onClose}><p class="small muted" role="status">{failed === 'updated' ? STALE_UPDATED : failed ? 'The wallet tools could not be loaded. Check the connection and try again.' : 'Loading…'}</p></Sheet>;
}

/** APP-look: the desktop column on the right (the receipt, and the check sheet: app-look/screens2). Like a sheet for the
 *  keyboard: focus moves to its heading when it opens, Escape inside it closes it, and focus
 *  goes back to what opened it. It is not modal: the chat stays usable. */
export function SideCol({ title, label, closeLabel = 'Close', onClose, onBack, children }: { title: string; label?: string; closeLabel?: string; onClose: () => void; onBack?: () => void; children: ComponentChildren }) {
  const h = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null;
    h.current?.focus({ preventScroll: true });
    return () => { const a = document.activeElement; if (from?.isConnected && (!a || a === document.body || a.closest?.('.receipt-col'))) from.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => { h.current?.focus({ preventScroll: true }); }, [title]);
  return (
    <aside class="receipt-col" aria-label={label ?? title} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <div class="rc-head">{onBack && <button class="x rc-back" onClick={onBack} aria-label="Back"><Icon name="back" size={18} /></button>}<h2 class="sheet-title" tabIndex={-1} ref={h}>{title}</h2><button class="x" onClick={onClose} aria-label={closeLabel}><Icon name="close" size={18} /></button></div>
      {children}
    </aside>
  );
}
function ReceiptCol({ onClose, children }: { onClose: () => void; children: ComponentChildren }) {
  return <SideCol title="Receipt" label="Answer receipt" closeLabel="Close receipt" onClose={onClose}>{children}</SideCol>;
}
