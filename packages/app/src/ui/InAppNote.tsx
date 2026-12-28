// NIGHT-1al: shown when r0 runs inside a social or chat app's own browser (lib/inAppBrowser.ts): what can be lost there,
// and one tap toward the phone's real browser (Copy link; on Android also Open in Chrome). Loaded only when it applies,
// so it takes the copy function from the first screen's code instead of importing it (no extra shared chunk).
import { useState } from 'preact/hooks';
import { chromeIntent, inAppText } from '../lib/inAppText.ts';
import { inAppBrowser, inAppTipDismissed, dismissInAppTip, type InApp } from '../lib/inAppBrowser.ts';

export function InAppNote({ x, copy }: { x: InApp; copy: (t: string) => Promise<void> }) {
  const [copied, setCopied] = useState<'yes' | 'no'>();
  const link = `${location.origin}/`;
  const chrome = x.android ? chromeIntent(link) : undefined;
  return <span class="inapp-note">
    <span>{inAppText(x)}</span>
    <span class="inapp-acts">
      {chrome && <a class="btn ghost small" href={chrome}>Open in Chrome</a>}
      <button class="btn ghost small" onClick={() => { copy(link).then(() => setCopied('yes'), () => setCopied('no')); }}>Copy link</button>
      <span class="small muted" role="status">{copied === 'yes' ? `Copied: ${location.host}` : copied === 'no' ? `Could not copy. The address is ${location.host}` : ''}</span>
    </span>
  </span>;
}

// The detection too: this module loads after the first screen for every visitor (it is small), so the first load
// carries only the loader in App.tsx. hasWallet is passed in for the same reason as `copy`.
export function here(hasWallet: boolean): InApp | undefined {
  try { return inAppBrowser(navigator.userAgent, matchMedia('(display-mode: standalone)').matches || !!(navigator as any).standalone, hasWallet); } catch { return undefined; }
}
export { inAppTipDismissed as dismissed, dismissInAppTip as dismiss };
