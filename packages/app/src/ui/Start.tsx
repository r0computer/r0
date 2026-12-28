// U-firstpaint: the first thing on screen. The app itself is about 700 KB of code; on a slow phone connection that was
// six seconds of an empty page. This small part loads first, shows the intro on a first visit (or the r0 mark) and
// fetches the app meanwhile. It reads nothing from the vault and asks the network for nothing but the app's own code.
import { useEffect, useState } from 'preact/hooks';
import type { FunctionComponent } from 'preact';
import { Brand } from './Brand.tsx';
import { Onboarding } from './Onboarding.tsx';
import { isOnboarded, introRoute } from '../lib/onboarding.ts';
import { missingFeatures, TOO_OLD_TITLE, TOO_OLD_TEXT, TOO_OLD_NEXT } from '../lib/browserSupport.ts';

// U-share: a shared answer (#/s/...) opens its own small page: no account, no vault, not the app.
export const isShareRoute = (h: string) => /^#\/s(?:\/|$)/.test(h);
// LCARD: a launch card (#/lc/...) is checked on the same kind of small page.
export const isCardRoute = (h: string) => /^#\/lc(?:\/|$)/.test(h);
// TRACK-zk: making (#/track) and checking (#/tc/...) a track card are small pages too (no vault, no model).
export const isTrackRoute = (h: string) => /^#\/(track|tc)(?:\/|$)/.test(h);
const kind = (h: string) => (isShareRoute(h) ? 's' : isCardRoute(h) ? 'lc' : isTrackRoute(h) ? (/^#\/track/.test(h) ? 'tm' : 'tc') : '');
const share = !!kind(location.hash);
// NIGHT-1ak: a browser that cannot read the app's code gets one plain page at once, not the intro and then a load
// failure. Shared answers, launch cards and track cards still try to load (their code may work there).
const tooOld = !!missingFeatures();
const load = () => isShareRoute(location.hash) ? import('./Share.tsx').then((m) => m.SharePage)
  : isCardRoute(location.hash) ? import('./LaunchCard.tsx').then((m) => m.LaunchCardPage)
  : isTrackRoute(location.hash) ? import('./Track.tsx').then((m) => (/^#\/track/.test(location.hash) ? m.TrackMakePage : m.TrackCheckPage)) : tooOld ? Promise.reject(new Error('browser too old')) : import('./App.tsx').then((m) => m.App);
let first: ReturnType<typeof load> | undefined = load(); // at once, not after the first render
first.catch(() => {});
// Switching between a shared answer and the app in the same tab (address bar, back button) loads the page again.
const first0 = kind(location.hash);
addEventListener('hashchange', () => { if (kind(location.hash) !== first0) location.reload(); });

export function Start() {
  const [app, setApp] = useState<{ C: FunctionComponent }>();
  const [failed, setFailed] = useState(false);
  const [intro, setIntro] = useState(!share && !isOnboarded() && introRoute(location.hash));
  useEffect(() => { (first ?? load()).then((C) => setApp({ C }), () => setFailed(true)); first = undefined; }, []);
  if (app) return <app.C />;
  if (tooOld && (failed || !share)) return (
    <div class="center col load-failed" role="alert">
      <Brand size={28} as="b" />
      <p><strong>{TOO_OLD_TITLE}</strong></p>
      <p>{TOO_OLD_TEXT}</p>
      <p class="muted">{TOO_OLD_NEXT}</p>
    </div>
  );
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
