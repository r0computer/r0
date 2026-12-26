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
import { takePreviewLink, onOtherTab } from './lib/tradePreview.ts';
import './style.css';
import { takeShare } from './lib/shareTarget.ts';

// Item 112: before the first render. Every Preact render (this one and all re-renders) is marked as r0's own.
startPageWatch(document, options, import.meta.env.DEV);
installImeGuard(window); // U-ime: before every other key handler
applyTextSize(); // before the first paint
takeShare(); // NIGHT-1u: a share from the system share sheet, asked of the service worker at once
takePreviewLink(); // MAIN-test: an owner preview link is read once and taken out of the address bar
addEventListener('hashchange', () => { if (takePreviewLink()) location.reload(); }); // opened in a tab that is already open
addEventListener('storage', (e) => { if (onOtherTab(e)) location.reload(); }); // FIX-previewlink: opened in another tab
ownMutation(() => render(<Start />, document.getElementById('app')!));
// Local tests opt in with localStorage r0-sw-local=1 (service workers also run on http://127.0.0.1).
if ('serviceWorker' in navigator && (location.protocol === 'https:' || (location.hostname === '127.0.0.1' && localStorage.getItem('r0-sw-local') === '1'))) navigator.serviceWorker.register('/sw.js').catch(() => {});
