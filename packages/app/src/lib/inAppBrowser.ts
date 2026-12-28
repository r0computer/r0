// NIGHT-1al: after an announcement most phone users tap a link inside X, Instagram, Facebook, TikTok, LinkedIn or a
// chat app, and r0 opens in that app's own browser. Those browsers often offer no passkey, and some of them drop a
// site's storage when they close, which takes the vault (chats, credits, receipts) with it; there is also no way to add
// r0 to the Home Screen from there, so the Safari tip (NIGHT-1s) told people to do what they could not. r0 now names the
// app and says how to open r0 in the phone's browser. Read from the user agent on this device only; nothing is sent.
// Only the detection is in the first load; the note's words and buttons (ui/InAppNote.tsx) load when it applies.

/** Wallet apps' browsers keep a site's storage and hand r0 their wallet; they are not treated as in-app browsers here. */
const WALLET = /MetaMaskMobile|CoinbaseWallet|CoinbaseRetail|Trust\/|TrustWallet|Rainbow|OKApp|Phantom|Zerion|Uniswap|Rabby|imToken|TokenPocket|BitKeep|Bitget/i;

const APPS: [RegExp, string][] = [
  [/Instagram/, 'Instagram'],
  [/\bFBAN\/Messenger|\bMessengerForiOS|\bFB_IAB\/Orca/, 'Messenger'],
  [/\bFBAN\/|\bFBAV\/|\bFB_IAB\//, 'Facebook'],
  [/\bmusical_ly|\bBytedanceWebview|\bTikTok\b|\bTrill_/, 'TikTok'],
  [/\bLinkedInApp\b/, 'LinkedIn'],
  [/\bSnapchat\b/, 'Snapchat'],
  [/\bTwitter\b/, 'X'],
  [/\bThreads\b|\bBarcelona\b/, 'Threads'],
  [/\bPinterest\b/, 'Pinterest'],
  [/\bLine\/\d/, 'LINE'],
  [/\bMicroMessenger\//, 'WeChat'],
  [/\bTelegram/, 'Telegram'],
  [/\bDiscord\//, 'Discord'],
  [/\bReddit\b/, 'Reddit'],
  [/\bGSA\//, 'the Google app'],
];

export interface InApp { app: string; android: boolean }

/** The app whose own browser r0 runs in, or undefined in a normal browser, an installed r0 or a wallet's browser. */
export function inAppBrowser(ua: string, standalone: boolean, hasWallet = false): InApp | undefined {
  if (standalone || hasWallet || WALLET.test(ua)) return undefined;
  const android = /Android/.test(ua);
  const ios = /iPhone|iPad|iPod/.test(ua);
  if (!android && !ios) return undefined; // desktop apps open links in the real browser
  for (const [re, app] of APPS) if (re.test(ua)) return { app, android };
  // Unnamed: Android WebView says "; wv)"; an iOS app's own WebKit view leaves out "Safari/" (Safari, Chrome, Firefox
  // and Edge on iOS all carry it; a Home Screen r0 is caught by `standalone` above).
  if (android ? /;\s*wv\)/.test(ua) : !/Safari\//.test(ua)) return { app: 'this app', android };
  return undefined;
}

export const INAPP_TIP_KEY = 'r0-inapp-tip';
export function inAppTipDismissed(): boolean { try { return localStorage.getItem(INAPP_TIP_KEY) === 'dismissed'; } catch { return true; } }
export function dismissInAppTip(): void { try { localStorage.setItem(INAPP_TIP_KEY, 'dismissed'); } catch { /* storage blocked */ } }
