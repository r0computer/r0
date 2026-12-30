// Item 36: the status feed is linked from the status page and the app's head, and is well-formed Atom
// (parsed by the browser's own XML parser).
// usage: node tests/browser/feed.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0t';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 } });
await p.goto(url + '#/status');
await p.locator('.page-rows').getByRole('button', { name: 'How this page works' }).click(); // APP-rest: the paragraphs are behind this row
await p.getByRole('link', { name: 'status feed (Atom)' }).waitFor({ timeout: 20000 });
const head = await p.locator('link[rel=alternate][type="application/atom+xml"]').getAttribute('href');
if (head !== '/api/status/feed.xml') throw new Error('no feed link in head');
// The app page enforces Trusted Types (no parsing of strings into documents), so parse in a blank page.
const res = await fetch(new URL('api/status/feed.xml', url));
const type = res.headers.get('content-type');
const blank = await b.newPage();
const r = await blank.evaluate(async ([text, type]) => {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return { error: 'not well-formed' };
  const ns = 'http://www.w3.org/2005/Atom';
  const entries = doc.getElementsByTagNameNS(ns, 'entry');
  return { type, root: doc.documentElement.localName, ns: doc.documentElement.namespaceURI === ns, entries: entries.length, first: entries[0]?.getElementsByTagNameNS(ns, 'title')[0]?.textContent ?? null,
    // APP-rest: each entry links to its card, which an address can open (#/status/st-<id>)
    cardLinks: [...entries].every((e) => /#\/status\/st-[A-Za-z0-9_-]+$/.test(e.getElementsByTagNameNS(ns, 'link')[0]?.getAttribute('href') ?? '')) };
}, [await res.text(), type]);
if (r.entries && !r.cardLinks) throw new Error('an entry does not link to its card');
if (r.error || r.root !== 'feed' || !r.ns || !/atom\+xml/.test(r.type)) throw new Error(JSON.stringify(r));
await p.getByRole('link', { name: 'status feed (Atom)' }).scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/feed-link.png` });
console.log(JSON.stringify(r));
await b.close();
