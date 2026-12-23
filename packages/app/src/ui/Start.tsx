// U-firstpaint: the first thing on screen. The app itself is about 700 KB of code; on a slow phone connection that was
// six seconds of an empty page. This small part loads first, shows the intro on a first visit (or the r0 mark) and
// fetches the app meanwhile. It reads nothing from the vault and asks the network for nothing but the app's own code.
import { useEffect, useState } from 'preact/hooks';
import type { FunctionComponent } from 'preact';
import { Brand } from './Brand.tsx';
import { Onboarding } from './Onboarding.tsx';
import { isOnboarded, introRoute } from '../lib/onboarding.ts';

// U-share: a shared answer (#/s/...) opens its own small page: no account, no vault, not the app.
export const isShareRoute = (h: string) => /^#\/s(?:\/|$)/.test(h);
const share = isShareRoute(location.hash);
const load = () => share ? import('./Share.tsx').then((m) => m.SharePage) : import('./App.tsx').then((m) => m.App);
let first: ReturnType<typeof load> | undefined = load(); // at once, not after the first render
first.catch(() => {});
// Switching between a shared answer and the app in the same tab (address bar, back button) loads the page again.
addEventListener('hashchange', () => { if (isShareRoute(location.hash) !== share) location.reload(); });

export function Start() {
  const [app, setApp] = useState<{ C: FunctionComponent }>();
  const [failed, setFailed] = useState(false);
  const [intro, setIntro] = useState(!share && !isOnboarded() && introRoute(location.hash));
  useEffect(() => { (first ?? load()).then((C) => setApp({ C }), () => setFailed(true)); first = undefined; }, []);
  if (app) return <app.C />;
  if (failed) return (
    <div class="center col load-failed" role="alert">
      <Brand size={28} as="b" />
      <p>r0 could not be loaded. Check your connection and try again. If it keeps happening, your browser may have refused a file that was changed on the way.</p>
      {/* A failed module stays failed until the page is loaded again. */}
      <button class="btn" onClick={() => location.reload()}>Try again</button>
    </div>
  );
  if (intro) return <Onboarding onDone={() => setIntro(false)} />;
  return <div class="center start" role="status"><Brand size={28} as="b" /><p class="muted small">Loading…</p></div>;
}
