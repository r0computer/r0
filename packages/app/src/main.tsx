import "./previewShim.ts"; // APP-look preview builds only: its own storage names (empty in a normal build)
import "./trustedTypes.ts"; // first: installs the Trusted Types policy before any other module runs
import "./frameGuard.ts"; // item 123: inside a frame, shows a notice and stops every module after it
import "./streamIter.ts"; // U-safari: stream async iteration where the browser lacks it (WebKit)
import { watchInstall } from './lib/installApp.ts';
watchInstall(); // NIGHT-1y: Chrome's install offer can come before the app has rendered
import { installImeGuard } from './lib/shortcuts.ts';
import { render, options } from 'preact';
import { Start } from './ui/Start.tsx';
import { startPageWatch, ownMutation } from './lib/pageWatch.ts';
import { applyTextSize } from './lib/textSize.ts';
import { applyContrast } from './lib/contrast.ts';
import { takePreviewLink, onOtherTab } from './lib/tradePreview.ts';
import { takeSvagLink } from './lib/svagLink.ts';
import { takeWithLink } from './lib/withLink.ts';
import './style.css';
import './look.css'; // APP-look
import { takeShare } from './lib/shareTarget.ts';

// Item 112: before the first render. Every Preact render (this one and all re-renders) is marked as r0's own.
startPageWatch(document, options, import.meta.env.DEV);
installImeGuard(window); // U-ime: before every other key handler
applyTextSize(); // before the first paint
applyContrast(); // NIGHT-52a: before the first paint
takeShare(); // NIGHT-1u: a share from the system share sheet, asked of the service worker at once
takePreviewLink(); // MAIN-test: an owner preview link is read once and taken out of the address bar
takeSvagLink(); // SVAG-in: the hidden entry #/svag switches the SVAG chip on for this device
takeWithLink(); // ROOMS ALONE: #/with/<agent id> opens a chat with that agent of r0 rooms
addEventListener('hashchange', () => { if (takePreviewLink() || takeSvagLink() || takeWithLink()) location.reload(); }); // opened in a tab that is already open
addEventListener('storage', (e) => { if (onOtherTab(e)) location.reload(); }); // FIX-previewlink: opened in another tab
ownMutation(() => render(<Start />, document.getElementById('app')!));
// Local tests opt in with localStorage r0-sw-local=1 (service workers also run on http://127.0.0.1).
// NIGHT-1ar: registered once the page has loaded (and a moment later, for the parts the intro fetches), so the worker's
// copy of the app comes from the browser's cache; registered at once, it downloaded every file the page was loading a
// second time, on a phone's first visit, competing with that first load.
if ('serviceWorker' in navigator && (location.protocol === 'https:' || (location.hostname === '127.0.0.1' && localStorage.getItem('r0-sw-local') === '1'))) {
  const reg = () => setTimeout(() => { navigator.serviceWorker.register('/sw.js').catch(() => {}); }, 3000);
  if (document.readyState === 'complete') reg(); else addEventListener('load', reg, { once: true });
}
