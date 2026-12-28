// NIGHT-1al: the words of the in-app browser note and the Android one-tap link to Chrome. Loaded only with the note.
import type { InApp } from './inAppBrowser.ts';

const appName = (x: InApp) => (x.app === 'this app' ? 'this app' : `${x.app}'s`);
/** One plain paragraph: what can go wrong here, and the way out. */
export function inAppText(x: InApp): string {
  const where = x.app === 'this app' ? "an app's own browser" : `${appName(x)} own browser`;
  const browser = x.android ? 'Chrome' : 'Safari';
  return `You opened r0 inside ${where}. It may offer no passkey, and it can delete what r0 keeps on this phone when it closes: your chats and credits would go with it. For a setup that lasts, open r0 in ${browser}: tap the menu (⋯ or ⋮) and choose Open in browser, or copy the link.`;
}

/** Android: one tap opens the same address in Chrome (most in-app browsers pass intent links on). */
export function chromeIntent(href: string): string | undefined {
  try {
    const u = new URL(href);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
    return `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=${u.protocol.slice(0, -1)};package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(u.origin + u.pathname)};end`;
  } catch { return undefined; }
}
