// Item 123: r0 does not run inside another page. A meta CSP cannot set frame-ancestors and the web server sends no
// X-Frame-Options, so any site could load the app in a frame and lay its own content over it, tricking clicks on
// panic, sync codes or settings. When framed, this module shows a short notice and stops: it throws, which aborts
// the evaluation of every module after it, so no vault is opened, no service worker registered, nothing sent.

/** True when this window is not the top-level page (also when the browser hides the top window from us). */
import { MARK_PATH, MARK_VIEWBOX } from './ui/markPath.ts';

export function isFramed(w: { self: unknown; top: unknown } = window): boolean {
  try { return w.self !== w.top; } catch { return true; }
}

export function showFramedNotice(doc: Document = document): void {
  const box = doc.createElement('main');
  box.setAttribute('role', 'alert');
  // Colours and font from tokens.css (in the stylesheet the page links, which loads without any script).
  box.style.cssText = 'font: 15px/1.5 var(--font-sans, sans-serif); color: var(--fg); background: var(--bg); padding: 24px; max-width: 34em';
  // U-favicon: the r0 mark + name, as in the app header (built from nodes: no markup strings under Trusted Types).
  const NS = 'http://www.w3.org/2000/svg';
  const brand = doc.createElement('div');
  brand.style.cssText = 'display: flex; align-items: center; gap: 10px; font-weight: 600; font-size: 18px; margin: 0 0 16px; color: var(--fg-strong, #fff)';
  const svg = doc.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', MARK_VIEWBOX); svg.setAttribute('width', '24'); svg.setAttribute('height', '24'); svg.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS(NS, 'path');
  path.setAttribute('fill', 'currentColor'); path.setAttribute('d', MARK_PATH);
  svg.append(path);
  brand.append(svg, doc.createTextNode('r0'));
  const h = doc.createElement('h1');
  h.style.cssText = 'font-size: 18px; margin: 0 0 8px';
  h.textContent = 'r0 does not run inside another page';
  const p = doc.createElement('p');
  p.textContent = 'Another site has put r0 in a frame, where it could hide or cover parts of what you see. Nothing was opened or sent from here. Open r0 directly:';
  const a = doc.createElement('a');
  a.href = location.origin + '/';
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = location.host || 'r0';
  a.style.color = 'var(--accent)';
  box.append(brand, h, p, a);
  doc.body.replaceChildren(box);
  doc.documentElement.style.background = 'var(--bg)';
}

if (typeof window !== 'undefined' && isFramed()) {
  showFramedNotice();
  throw new Error('r0: not started inside a frame');
}
export {};
