// Page watch (item 112): notice DOM changes that r0 did not make. A browser extension with access to this site can
// read the decrypted chat from the page; none of r0's encryption covers that (threat T31). A web page cannot list
// extensions, and an extension that only reads leaves no trace. Many do change the page, though (injected panels,
// scripts, frames, styles, marker attributes), and the browser's own translation rewrites it and sends its text to a
// translation service. This module records such changes so the app can say so, and strict mode can refuse to send.
//
// What r0 itself does to the DOM: it renders everything inside #app (no portals, no custom elements, no <style> or
// <script> elements, one data-* attribute), and the bundler adds <link rel="modulepreload|stylesheet|preload"> to
// <head> for lazy chunks, always from this origin. Review 113: r0's own DOM writes all happen inside Preact render
// flushes (wrapped by ownMutation), so inside #app anything that happens outside a flush counts too: any element or
// text added, removed or changed, any attribute changed (except the browser opening a <details>).

export type ChangeKind = 'script' | 'frame' | 'style' | 'element' | 'attribute' | 'translate' | 'blocked';
export interface PageChange { kind: ChangeKind; what: string; at: string }

/** The subset of a DOM element this module reads, so the rules can be unit-tested without a DOM. */
export interface ElLike { tagName: string; namespaceURI?: string | null; getAttribute(n: string): string | null; attributes?: ArrayLike<{ name: string }> }
export type Where = 'head' | 'body' | 'html' | 'app';

const APP_DATA_ATTRS = new Set(['data-autofocus']);
const SCRIPTY = new Set(['script', 'noscript']);
const FRAMES = new Set(['iframe', 'frame', 'frameset', 'object', 'embed', 'portal', 'fencedframe']);
const STYLES = new Set(['style']);
const HEAD_OK = new Set(['meta', 'title', 'link', 'script', 'style']); // style: see headAllowed (never ours, but checked there)
const HTML_NS = 'http://www.w3.org/1999/xhtml';
import { MATHML_NS, MATH_TAGS } from './mathTags.ts';
const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_KEPT = 20;

const tag = (el: ElLike) => el.tagName.toLowerCase();
const short = (s: string, n = 60) => (s.length > n ? s.slice(0, n) + '…' : s);

/** Same scheme and host (not URL.origin, which is "null" for app schemes such as capacitor://). */
function sameOrigin(href: string | null, origin: string): boolean {
  if (!href) return false;
  try { const b = new URL(origin + '/'); const u = new URL(href, b); return u.protocol === b.protocol && u.host === b.host; } catch { return false; }
}
/** The meta tags in r0's index.html. */
const OWN_META = new Set(['viewport', 'theme-color', 'description', 'referrer', 'google', 'twitter:card']);
/** U-share: the link preview tags (property=, not name=). */
const OWN_META_PROPERTY = new Set(['og:type', 'og:site_name', 'og:title', 'og:description', 'og:image', 'og:image:width', 'og:image:height', 'og:image:alt']);
let devMode = false;

/** Head elements r0 itself puts there: those in index.html (checked at start) and the bundler's preload links. */
export function headAllowed(el: ElLike, origin: string, initial: boolean): boolean {
  const t = tag(el);
  if (!HEAD_OK.has(t)) return false;
  if (t === 'title') return initial;
  if (t === 'meta') return initial && (el.getAttribute('charset') !== null || OWN_META.has(el.getAttribute('name') ?? '') || OWN_META_PROPERTY.has(el.getAttribute('property') ?? '') || (el.getAttribute('http-equiv') ?? '').toLowerCase() === 'content-security-policy');
  if (t === 'style') return devMode && el.getAttribute('data-vite-dev-id') !== null; // the dev server's CSS (never in a build)
  if (t === 'script') {
    const type = el.getAttribute('type');
    if (!initial) return false;
    if (type === 'importmap') return !el.getAttribute('src');
    return type === 'module' && sameOrigin(el.getAttribute('src'), origin);
  }
  // link
  const rel = (el.getAttribute('rel') ?? '').toLowerCase();
  const href = el.getAttribute('href');
  if (['modulepreload', 'stylesheet', 'preload'].includes(rel)) return sameOrigin(href, origin);
  return initial && ['manifest', 'alternate', 'icon', 'apple-touch-icon'].includes(rel) && sameOrigin(href, origin);
}

/** Classify an element found in the page. Returns undefined when r0 put it there. */
export function classifyElement(el: ElLike, where: Where, origin: string, initial = false): PageChange | undefined {
  const t = tag(el);
  const at = new Date().toISOString();
  const name = `<${t}>`;
  if (where === 'head') {
    if (headAllowed(el, origin, initial)) return undefined;
    if (t === 'script') return { kind: 'script', what: `a script ${name} added to the page head${el.getAttribute('src') ? ' from ' + short(srcHost(el.getAttribute('src')!, origin)) : ''}`, at };
    if (t === 'style' || t === 'link') return { kind: 'style', what: `a style ${name} added to the page head`, at };
    return { kind: 'element', what: `an element ${name} added to the page head`, at };
  }
  if (where === 'body' || where === 'html') {
    if (initial && where === 'body' && (t === 'script' && el.getAttribute('type') === 'module' && sameOrigin(el.getAttribute('src'), origin))) return undefined;
    if (initial && where === 'body' && t === 'div' && el.getAttribute('id') === 'app') return undefined;
    return elementInApp(el, at) ?? { kind: 'element', what: `an element ${name} added to the page outside r0's app`, at };
  }
  return elementInApp(el, at);
}

function srcHost(src: string, origin: string): string {
  try { const u = new URL(src, origin + '/'); return sameOrigin(src, origin) ? 'this site' : u.host; } catch { return 'an unreadable address'; }
}

function elementInApp(el: ElLike, at: string): PageChange | undefined {
  const t = tag(el);
  const ns = el.namespaceURI ?? HTML_NS;
  if (SCRIPTY.has(t)) return { kind: 'script', what: `a script <${t}> added inside the chat`, at };
  if (FRAMES.has(t)) return { kind: 'frame', what: `an embedded frame <${t}> added to the page`, at };
  if (STYLES.has(t) || t === 'link') return { kind: 'style', what: `a style <${t}> added inside the chat`, at };
  if (t === 'font' && ns === HTML_NS) return { kind: 'translate', what: 'the page was translated (translation sends the page text to a translation service)', at };
  if (t.includes('-')) return { kind: 'element', what: `an element <${short(t, 40)}> added to the page (r0 uses no custom elements)`, at };
  if (ns !== HTML_NS && ns !== SVG_NS && !(ns === MATHML_NS && MATH_TAGS.has(t))) return { kind: 'element', what: `an element <${short(t, 40)}> from another markup language added to the page`, at };
  const a = foreignAttr(el);
  if (a) return { kind: 'attribute', what: `an attribute ${a} set on <${t}>`, at };
  return undefined;
}

/** An attribute r0 never sets: event handler attributes and data-* other than its own. */
export function isForeignAttr(name: string): boolean {
  const n = name.toLowerCase();
  if (/^on[a-z]/.test(n)) return true;
  return n.startsWith('data-') && !APP_DATA_ATTRS.has(n);
}

function foreignAttr(el: ElLike): string | undefined {
  const list = el.attributes;
  if (!list) return undefined;
  for (let i = 0; i < list.length; i++) if (isForeignAttr(list[i].name)) return short(list[i].name, 40);
  return undefined;
}

/** Attribute changes on <html>, <head> or <body>. r0 sets none after load except lang (never changed) at build. */
export function classifyRootAttr(target: 'html' | 'head' | 'body', name: string, value: string | null, initialAttrs: Set<string>): PageChange | undefined {
  const at = new Date().toISOString();
  const n = name.toLowerCase();
  if (target === 'html' && (n === 'class' && /\btranslated-(ltr|rtl)\b/.test(value ?? '') || n === 'lang' && !initialAttrs.has('lang:' + value))) {
    return { kind: 'translate', what: 'the page was translated (translation sends the page text to a translation service)', at };
  }
  if (initialAttrs.has(`${n}:${value ?? ''}`)) return undefined;
  return { kind: 'attribute', what: `an attribute ${short(n, 40)} set on <${target}>`, at };
}

// ---- live watcher ----

let changes: PageChange[] = [];
let total = 0;
const seen = new Set<string>();
const MAX_SEEN = 500;
const listeners = new Set<() => void>();
let started = false;
let observer: MutationObserver | undefined;
let foreign: (recs: MutationRecord[]) => void = () => {};
let shadowScan: () => void = () => {};

export function record(c: PageChange): void {
  total++;
  const key = c.kind + '|' + c.what;
  if (seen.has(key)) return;
  if (seen.size < MAX_SEEN) seen.add(key);
  if (changes.length < MAX_KEPT) changes = [...changes, c];
  for (const f of listeners) { try { f(); } catch { /* listener errors must not stop the watch */ } }
}

export function pageChanges(): { total: number; list: PageChange[] } { return { total, list: changes }; }
export function onPageChange(f: () => void): () => void { listeners.add(f); return () => listeners.delete(f); }
/** Tests only. */
export function resetPageWatch(): void { changes = []; total = 0; seen.clear(); }

/** Run r0's own DOM writes (a Preact render). Changes queued before it are judged as foreign first; the changes it
 *  makes are dropped. Nothing else can run in between: extensions run in their own tasks. */
export function ownMutation<T>(fn: () => T): T {
  if (observer) foreign(observer.takeRecords());
  try { return fn(); } finally { observer?.takeRecords(); }
}

/** What is stored with an answer: how many distinct changes the watch had seen. */
export interface PageSnap { changes: number; first?: string; watched: boolean }
export function pageSnapshot(): PageSnap {
  if (observer) { foreign(observer.takeRecords()); shadowScan(); }
  return { changes: changes.length, ...(changes[0] ? { first: changes[0].what } : {}), watched: started };
}
/** The snapshot with more changes (taken when a message is sent and when its answer ends). */
export function worsePage(a: PageSnap, b: PageSnap): PageSnap { return b.changes > a.changes ? b : a; }

const RELOAD = 'After removing the extension (or turning translation off), reload the page.';
export const PAGE_STRICT = `Strict mode: something outside r0 changed this page, so a browser extension or the browser itself may be reading it. Nothing was sent. ${RELOAD} Or turn strict mode off in Settings.`;
export function pageRefusal(): string | undefined { if (observer) foreign(observer.takeRecords()); return changes.length ? PAGE_STRICT : undefined; }

/** U-pagewatch-names: common extensions, known by the marks they leave in the page (an attribute or element name). */
export const KNOWN_EXTENSIONS: { name: string; does: string; re: RegExp }[] = [
  { name: 'ColorZilla', does: 'a colour picker', re: /\bcz-shortcut-listen\b/ },
  { name: 'Grammarly', does: 'a writing assistant that sends what you type to its servers', re: /grammarly|\bdata-gr-ext|\bdata-new-gr-c-s/ },
  { name: 'LastPass', does: 'a password manager', re: /lastpass/ },
  { name: '1Password', does: 'a password manager', re: /1password|\bdata-1p-/ },
  { name: 'Bitwarden', does: 'a password manager', re: /bitwarden/ },
  { name: 'Dashlane', does: 'a password manager', re: /dashlane/ },
  { name: 'Dark Reader', does: 'a dark-theme extension', re: /darkreader/ },
];
/** The known extensions behind these changes, and how many changes none of them explains. */
export function knownExtensions(list: PageChange[]): { known: typeof KNOWN_EXTENSIONS; unknown: number } {
  const known = new Set<(typeof KNOWN_EXTENSIONS)[number]>();
  let unknown = 0;
  for (const c of list) {
    const k = KNOWN_EXTENSIONS.find((x) => x.re.test(c.what.toLowerCase()));
    if (k) known.add(k); else unknown++;
  }
  return { known: [...known], unknown };
}
const fixes = (one: boolean) => `To keep ${one ? 'it' : 'them'} out of r0: remove ${one ? 'it' : 'them'}, set ${one ? 'its' : 'their'} site access to "On click" in the browser's extension settings, or use a private window (extensions stay off there unless you allowed them).`;
const and = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** Plain summary for the warning by the message box. */
export function describeChanges(list: PageChange[]): string {
  if (!list.length) return '';
  const tr = list.some((c) => c.kind === 'translate');
  const other = list.filter((c) => c.kind !== 'translate');
  const parts: string[] = [];
  if (tr) parts.push('The page was translated: the browser sends the text it translates, including your chats, to a translation service.');
  const { known, unknown } = knownExtensions(other);
  if (other.length && known.length && !unknown) {
    const one = known.length === 1;
    parts.push(`The ${one ? 'extension' : 'extensions'} ${and(known.map((k) => `${k.name} (${k.does})`))} changed this page. Like any extension allowed on this site, ${one ? 'it' : 'they'} can read the page, including your chats. ${fixes(one)}`);
  } else if (other.length) {
    parts.push(`Something outside r0 changed this page (${other[0].what}${other.length > 1 ? `, and ${other.length - 1} more` : ''}). It is most likely a browser extension${known.length ? ` (${and(known.map((k) => k.name))} ${known.length > 1 ? 'are among them' : 'is one of them'})` : ''}, and it may be able to read your chats in plain text.`);
  }
  parts.push(RELOAD);
  return parts.join(' ');
}

/** Start watching. Call once, before the app renders, and render through ownMutation. `preactOptions` is Preact's
 *  `options` object: its render scheduler is wrapped so every re-render is an own mutation. Safe without a DOM. */
/** <html> attributes in r0's served page (item 114 added spell check and writing suggestions off). */
const HTML_ATTRS = new Set(['lang', 'translate=no', 'spellcheck=false', 'writingsuggestions=false']);

export function startPageWatch(doc: Document | undefined = (globalThis as any).document, preactOptions?: { debounceRendering?: (cb: () => void) => void }, dev = false): void {
  if (started || !doc || typeof MutationObserver === 'undefined') return;
  started = true;
  devMode = dev;
  const origin = doc.location ? `${doc.location.protocol}//${doc.location.host}` : '';
  const html = doc.documentElement;
  const root = doc.getElementById('app');
  const now = () => new Date().toISOString();
  const initialAttrs = new Set<string>();
  for (const el of [html, doc.head, doc.body]) if (el) for (const a of Array.from(el.attributes)) initialAttrs.add(`${a.name}:${a.value}`);
  // The server's HTML has these attributes only; anything else at start was added before r0's code ran.
  for (const a of Array.from(html.attributes)) if (!HTML_ATTRS.has(a.name === 'lang' ? 'lang' : `${a.name}=${a.value}`)) record(classifyRootAttr('html', a.name, a.value, new Set())!);
  // Review 116: one of r0's own <html> attributes missing at start (removed before r0's code ran) counts too.
  for (const want of HTML_ATTRS) { const n = want.split('=')[0]; if (!html.hasAttribute(n)) record({ kind: 'attribute', what: `the attribute ${n} removed from <html>`, at: now() }); }
  for (const t of ['head', 'body'] as const) { const el = doc[t]; if (el) for (const a of Array.from(el.attributes)) record(classifyRootAttr(t, a.name, a.value, new Set())!); }
  const inApp = (n: Node) => !!root && (n === root || root.contains(n));
  const whereOf = (n: Node): Where => {
    if (inApp(n)) return 'app';
    if (doc.head && doc.head.contains(n)) return 'head';
    if (doc.body && doc.body.contains(n)) return 'body';
    return 'html';
  };
  const label = (n: Node) => (n.nodeType === 1 ? `<${(n as Element).tagName.toLowerCase()}>` : 'text');
  const check = (el: Element, initial: boolean) => {
    const c = classifyElement(el, whereOf(el.parentNode ?? el), origin, initial);
    if (c) record(c);
  };
  // Initial scan: head, body and anything already inside #app (r0 has not rendered yet, so nothing belongs there).
  if (doc.head) for (const el of Array.from(doc.head.children)) check(el, true);
  if (doc.body) for (const el of Array.from(doc.body.children)) check(el, true);
  for (const el of Array.from(html.children)) if (el !== doc.head && el !== doc.body) check(el, true);
  if (root && root.childNodes.length) record({ kind: 'element', what: 'content added inside the chat before r0 started', at: now() });

  // Records here were made outside r0's renders.
  foreign = (muts) => {
    for (const m of muts) {
      const t = m.target;
      if (m.type === 'attributes' && m.attributeName) {
        const el = t as Element;
        if (el === html || el === doc.head || el === doc.body) {
          const c = classifyRootAttr(el === html ? 'html' : el === doc.head ? 'head' : 'body', m.attributeName, el.getAttribute(m.attributeName), initialAttrs);
          if (c) record(c);
        } else if (inApp(el) && !(m.attributeName === 'open' && el.tagName === 'DETAILS')) { // the browser toggles <details>
          record({ kind: 'attribute', what: `an attribute ${short(m.attributeName, 40)} changed on <${el.tagName.toLowerCase()}>`, at: now() });
        } else if (isForeignAttr(m.attributeName) && el.isConnected) {
          record({ kind: 'attribute', what: `an attribute ${short(m.attributeName, 40)} set on <${el.tagName.toLowerCase()}>`, at: now() });
        }
      } else if (m.type === 'characterData') {
        if (inApp(t)) record({ kind: 'element', what: 'text changed inside the chat', at: now() });
      } else if (m.type === 'childList') {
        const where: Where | undefined = t.isConnected ? whereOf(t) : undefined; // a detached target cannot be placed
        for (const n of Array.from(m.addedNodes)) {
          // A node already removed again: only what it is counts (a script or frame), not where it was.
          const c = n.nodeType === 1 ? (where ? classifyElement(n as Element, where, origin) : elementInApp(n as Element, now())) : undefined;
          if (c) record(c);
          else if (where === 'app') record({ kind: 'element', what: `${n.nodeType === 1 ? 'an element ' + label(n) : 'text'} added inside the chat`, at: now() });
        }
        if (where === 'app') for (const n of Array.from(m.removedNodes)) record({ kind: 'element', what: `${n.nodeType === 1 ? 'an element ' + label(n) : 'text'} removed from the chat`, at: now() });
      }
    }
  };
  observer = new MutationObserver((muts) => foreign(muts));
  observer.observe(html, { childList: true, subtree: true, attributes: true, characterData: true });
  if (preactOptions) {
    const prev = preactOptions.debounceRendering;
    preactOptions.debounceRendering = (cb) => (prev ?? queueMicrotask)(() => ownMutation(cb));
  }
  // An open shadow root on an element of r0 (r0 uses none); closed ones cannot be seen. Checked when sending.
  shadowScan = () => {
    if (!root) return;
    for (const el of Array.from(root.querySelectorAll('*'))) if (el.shadowRoot) { record({ kind: 'element', what: `a hidden layer (shadow root) attached to <${el.tagName.toLowerCase()}>`, at: now() }); break; }
  };

  // Content blocked by the page's security policy (CSP or Trusted Types): r0's own code triggers none.
  doc.addEventListener('securitypolicyviolation', (e: any) => {
    record({ kind: 'blocked', what: `the page's security policy blocked ${blockedWhat(e.blockedURI, e.violatedDirective ?? e.effectiveDirective, origin)}`, at: now() });
  });
}

function blockedWhat(uri: string | undefined, directive: string | undefined, origin: string): string {
  const d = (directive ?? '').split(' ')[0];
  const what = d.startsWith('script') ? 'a script' : d.startsWith('style') ? 'a style' : d.startsWith('connect') ? 'a connection' : d.startsWith('frame') || d.startsWith('child') ? 'a frame' : d.startsWith('img') ? 'an image' : d.startsWith('require-trusted-types') || d.startsWith('trusted-types') ? 'a write of HTML or script text' : 'content';
  if (!uri || uri === 'inline' || uri === 'eval' || uri === 'trusted-types-sink' || uri === 'trusted-types-policy') return what;
  return `${what} from ${short(srcHost(uri, origin))}`;
}
