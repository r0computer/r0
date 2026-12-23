// Item 112: page watch rules (what counts as a change r0 did not make), the snapshot stored with an answer, strict
// refusal, the panel row and the strict chat reader. The live observer is tested in tests/browser/pagewatch.mjs.
import { describe, it, expect, beforeEach } from 'vitest';
import { classifyElement, classifyRootAttr, headAllowed, isForeignAttr, record, pageSnapshot, pageRefusal, resetPageWatch, describeChanges, pageChanges, onPageChange, worsePage, PAGE_STRICT, type ElLike } from '../src/lib/pageWatch.ts';
import { messageRows } from '../src/lib/messagePanel.ts';
import { cleanChat } from '../src/lib/chatSchema.ts';
import { answerDoc, errorDoc } from '../../attest/src/checkDocs.ts';
import type { Msg } from '../src/lib/chats.ts';

const O = 'https://app.r0.computer';
const el = (tagName: string, attrs: Record<string, string> = {}, ns?: string): ElLike => ({
  tagName: tagName.toUpperCase(), namespaceURI: ns ?? 'http://www.w3.org/1999/xhtml',
  getAttribute: (n) => (n in attrs ? attrs[n] : null), attributes: Object.keys(attrs).map((name) => ({ name })),
});

describe('page watch rules', () => {
  it('allows every meta tag of index.html (a new tag there must be added to the watch)', async () => {
    const fs = await import('node:fs');
    const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const metas = [...html.matchAll(/<meta\s([^>]*?)\/?>/g)].map((m) => Object.fromEntries([...m[1].matchAll(/([\w:-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]])));
    expect(metas.length).toBeGreaterThan(10);
    for (const a of metas) expect([a, headAllowed(el('meta', a), O, true)]).toEqual([a, true]);
  });
  it('allows what r0 itself puts in the head', () => {
    expect(headAllowed(el('link', { rel: 'modulepreload', href: '/assets/x-1.js' }), O, false)).toBe(true);
    expect(headAllowed(el('link', { rel: 'stylesheet', href: '/assets/x.css' }), O, false)).toBe(true);
    expect(headAllowed(el('script', { type: 'module', src: '/assets/index.js' }), O, true)).toBe(true);
    expect(headAllowed(el('script', { type: 'importmap' }), O, true)).toBe(true);
    expect(headAllowed(el('meta', { name: 'viewport' }), O, true)).toBe(true);
    expect(headAllowed(el('meta', { charset: 'utf-8' }), O, true)).toBe(true);
    expect(headAllowed(el('meta', { 'http-equiv': 'Content-Security-Policy' }), O, true)).toBe(true);
    expect(headAllowed(el('meta', { name: 'grammarly' }), O, true)).toBe(false); // review 113: only r0's own meta tags
    // U-share: link preview tags, only as loaded with the page
    expect(headAllowed(el('meta', { property: 'og:image' }), O, true)).toBe(true);
    expect(headAllowed(el('meta', { property: 'og:image' }), O, false)).toBe(false);
    expect(headAllowed(el('meta', { property: 'og:video' }), O, true)).toBe(false);
    // review 113: app schemes (URL.origin is "null" there) compare by scheme and host
    expect(headAllowed(el('link', { rel: 'modulepreload', href: '/assets/a.js' }), 'capacitor://localhost', false)).toBe(true);
    expect(headAllowed(el('link', { rel: 'modulepreload', href: 'capacitor://other/a.js' }), 'capacitor://localhost', false)).toBe(false);
    expect(headAllowed(el('link', { rel: 'icon', href: '/icons/icon.svg' }), O, true)).toBe(true);
  });
  it('flags head additions r0 never makes', () => {
    expect(headAllowed(el('link', { rel: 'modulepreload', href: 'https://evil.example/x.js' }), O, false)).toBe(false);
    expect(headAllowed(el('script', { type: 'module', src: '/assets/late.js' }), O, false)).toBe(false); // only at start
    expect(headAllowed(el('meta', { name: 'x' }), O, false)).toBe(false);
    expect(headAllowed(el('style'), O, true)).toBe(false);
    expect(headAllowed(el('link', { rel: 'icon', href: '/i.svg' }), O, false)).toBe(false);
    const s = classifyElement(el('script', { src: 'https://cdn.example.net/spy.js' }), 'head', O);
    expect(s?.kind).toBe('script');
    expect(s?.what).toContain('cdn.example.net');
    expect(classifyElement(el('style'), 'head', O)?.kind).toBe('style');
  });
  it('allows #app and the module script in the body only at start', () => {
    expect(classifyElement(el('div', { id: 'app' }), 'body', O, true)).toBeUndefined();
    expect(classifyElement(el('script', { type: 'module', src: '/src/main.tsx' }), 'body', O, true)).toBeUndefined();
    expect(classifyElement(el('div', { id: 'app' }), 'body', O, false)?.kind).toBe('element');
    expect(classifyElement(el('grammarly-desktop-integration'), 'body', O, true)?.kind).toBe('element');
    expect(classifyElement(el('div', { class: 'sidebar' }), 'body', O)?.what).toContain("outside r0's app");
  });
  it('allows ordinary rendering inside the app, flags what r0 never renders', () => {
    for (const t of ['div', 'span', 'button', 'textarea', 'pre', 'code', 'ul', 'li', 'a', 'img']) expect(classifyElement(el(t, { class: 'x', 'aria-label': 'y' }), 'app', O)).toBeUndefined();
    expect(classifyElement(el('svg', {}, 'http://www.w3.org/2000/svg'), 'app', O)).toBeUndefined();
    expect(classifyElement(el('button', { 'data-autofocus': '' }), 'app', O)).toBeUndefined();
    expect(classifyElement(el('script'), 'app', O)?.kind).toBe('script');
    expect(classifyElement(el('iframe', { src: 'https://x.example' }), 'app', O)?.kind).toBe('frame');
    expect(classifyElement(el('embed'), 'app', O)?.kind).toBe('frame');
    expect(classifyElement(el('style'), 'app', O)?.kind).toBe('style');
    expect(classifyElement(el('font'), 'app', O)?.kind).toBe('translate');
    expect(classifyElement(el('my-helper-panel'), 'app', O)?.kind).toBe('element');
    expect(classifyElement(el('annotation-xml', {}, 'http://www.w3.org/1998/Math/MathML'), 'app', O)?.kind).toBe('element');
    expect(classifyElement(el('div', { 'data-gramm': 'false' }), 'app', O)?.kind).toBe('attribute');
    expect(classifyElement(el('img', { onerror: 'x()' }), 'app', O)?.kind).toBe('attribute');
  });
  it('foreign attributes', () => {
    expect(isForeignAttr('data-darkreader-inline-bgcolor')).toBe(true);
    expect(isForeignAttr('onclick')).toBe(true);
    expect(isForeignAttr('data-autofocus')).toBe(false);
    for (const a of ['class', 'id', 'aria-expanded', 'role', 'style', 'href']) expect(isForeignAttr(a)).toBe(false);
  });
  it('root attributes: translation, new attributes, the initial ones', () => {
    const init = new Set(['lang:en', 'translate:no']);
    expect(classifyRootAttr('html', 'class', 'translated-ltr', init)?.kind).toBe('translate');
    expect(classifyRootAttr('html', 'lang', 'de', init)?.kind).toBe('translate');
    expect(classifyRootAttr('html', 'lang', 'en', init)).toBeUndefined();
    expect(classifyRootAttr('body', 'data-gr-ext-installed', '', init)?.kind).toBe('attribute');
    expect(classifyRootAttr('html', 'data-darkreader-mode', 'dynamic', init)?.what).toContain('<html>');
  });
});

describe('page watch state', () => {
  beforeEach(() => resetPageWatch());
  it('starts clean; records distinct changes once; notifies', () => {
    expect(pageRefusal()).toBeUndefined();
    expect(pageSnapshot()).toEqual({ changes: 0, watched: false });
    let calls = 0;
    const off = onPageChange(() => calls++);
    const c = classifyElement(el('iframe'), 'app', O)!;
    record(c); record({ ...c, at: new Date(0).toISOString() });
    expect(calls).toBe(1);
    expect(pageChanges().total).toBe(2);
    expect(pageSnapshot()).toMatchObject({ changes: 1, first: c.what });
    expect(pageRefusal()).toBe(PAGE_STRICT);
    off();
  });
  it('keeps at most 20 distinct changes', () => {
    for (let i = 0; i < 50; i++) record({ kind: 'element', what: 'x' + i, at: '' });
    expect(pageChanges().list.length).toBe(20);
    expect(pageChanges().total).toBe(50);
  });
  it('keeps the worse of two snapshots', () => {
    expect(worsePage({ changes: 0, watched: true }, { changes: 2, first: 'x', watched: true })).toEqual({ changes: 2, first: 'x', watched: true });
    expect(worsePage({ changes: 1, first: 'a', watched: true }, { changes: 1, first: 'a', watched: true }).first).toBe('a');
  });
  it('describes translation and extensions in plain words', () => {
    const t = describeChanges([{ kind: 'translate', what: 'the page was translated', at: '' }]);
    expect(t).toMatch(/translation service/);
    const e = describeChanges([{ kind: 'script', what: 'a script', at: '' }, { kind: 'style', what: 'b', at: '' }]);
    expect(e).toMatch(/a script, and 1 more/);
    expect(e).toMatch(/browser extension/);
    expect(describeChanges([])).toBe('');
    expect(e).toMatch(/reload the page/);
    expect(PAGE_STRICT).toMatch(/reload the page/);
  });

  it('U-pagewatch-names: names known extensions with three fixes; unknown changes keep the general wording', () => {
    const cz = classifyRootAttr('body', 'cz-shortcut-listen', 'true', new Set())!;
    const t = describeChanges([cz]);
    expect(t).toMatch(/^The extension ColorZilla \(a colour picker\) changed this page\./);
    expect(t).toMatch(/remove it, set its site access to "On click".*private window/);
    expect(t).toMatch(/reload the page/);
    const gr = classifyElement({ tagName: 'GRAMMARLY-DESKTOP-INTEGRATION', getAttribute: () => null }, 'body', 'https://app.r0.computer')!;
    const two = describeChanges([cz, gr, cz]);
    expect(two).toMatch(/^The extensions ColorZilla \(a colour picker\) and Grammarly \(a writing assistant/);
    expect(two).toMatch(/they can read the page.*remove them/);
    const mixed = describeChanges([cz, { kind: 'script', what: 'a script <script> added inside the chat', at: '' }]);
    expect(mixed).toMatch(/^Something outside r0 changed this page/);
    expect(mixed).toMatch(/ColorZilla is one of them/);
    const unknown = describeChanges([{ kind: 'attribute', what: 'an attribute data-foo set on <div>', at: '' }]);
    expect(unknown).toMatch(/most likely a browser extension, and it may/);
    expect(unknown).not.toMatch(/one of them/);
    for (const [what, name] of [['an attribute data-lastpass-icon-root set on <div>', 'LastPass'], ['an element <com-1password-button> added to the page (r0 uses no custom elements)', '1Password'], ['an attribute data-darkreader-mode set on <html>', 'Dark Reader'], ['an attribute data-new-gr-c-s-check-loaded set on <body>', 'Grammarly']])
      expect(describeChanges([{ kind: 'attribute', what, at: '' }])).toContain(name);
  });
});

describe('page row in the answer panel', () => {
  const base: Msg = { role: 'assistant', content: 'hi', at: new Date().toISOString(), model: 'm' };
  it('no row for answers from before the watch', () => {
    expect(messageRows(base).find((r) => r.id === 'page')).toBeUndefined();
  });
  it('pass with an honest limit, warn naming the change, skip when not watched', () => {
    const p = messageRows({ ...base, page: { changes: 0, watched: true } }).find((r) => r.id === 'page')!;
    expect(p.status).toBe('pass');
    expect(p.sentence).toMatch(/while its answer arrived.*cannot rule one out/s);
    const w = messageRows({ ...base, page: { changes: 3, first: 'an embedded frame <iframe> added to the page', watched: true } }).find((r) => r.id === 'page')!;
    expect(w.status).toBe('warn');
    expect(w.sentence).toMatch(/<iframe>.*and 2 more/);
    expect(messageRows({ ...base, page: { changes: 0, watched: false } }).find((r) => r.id === 'page')!.status).toBe('skip');
    expect(answerDoc('page')).toContain('security.html#browser-extensions');
    expect(errorDoc(PAGE_STRICT)).toContain('security.html#browser-extensions');
  });
  it('strict chat reader keeps a well-formed page field and drops a bad one', () => {
    const now = Date.now();
    const chat = (page: unknown) => ({ id: 'c1', title: 't', model: 'm', createdAt: new Date(now - 1000).toISOString(), updatedAt: new Date(now - 1000).toISOString(), ttl: null, messages: [{ ...base, at: new Date(now - 1000).toISOString(), page }] });
    expect(cleanChat(chat({ changes: 1, first: 'x', watched: true }), now)?.messages[0].page).toEqual({ changes: 1, first: 'x', watched: true });
    for (const bad of [{ changes: -1, watched: true }, { changes: 1.5, watched: true }, { changes: 1 }, { changes: 1, watched: true, first: 'x'.repeat(301) }, 'yes']) {
      expect(cleanChat(chat(bad), now)?.messages[0].page).toBeUndefined();
    }
  });
});
