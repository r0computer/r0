// SA-filefuzz: fuzzing of the files a user opens on the device: Word, Excel and PowerPoint files (readDocument), chat
// exports of other apps (readExport) and r0 backup files (backup.open + merge). These are hostile inputs: a file from a
// stranger, a crafted export. Invariants, for every mutated input:
//  1. the reader returns, or throws a plain Error whose message is a sentence meant for the user (never a TypeError,
//     RangeError or SyntaxError from inside the code, which would show as "Cannot read properties of undefined");
//  2. it finishes within the time limit (no endless loop, no blow-up);
//  3. what it returns has the documented shape (strings where text is promised), and a restored backup merges without
//     throwing.
// Seeded: FUZZ_SEED=<n> FUZZ_ITERS=<n> [FUZZ_STATS=/tmp/stats.json] npx vitest run packages/app/test/fileFuzz.test.ts
import { describe, it, expect, vi, afterAll } from 'vitest';
import fs from 'node:fs';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
vi.mock('../src/lib/vault.ts', () => ({ get: async () => undefined, put: async () => {}, del: async () => {}, update: async () => {} }));
const { readDocument } = await import('../src/lib/docs.ts');
const { readExport } = await import('../src/lib/importChats.ts');
const backup = await import('../src/lib/backup.ts');

const ITERS = Number(process.env.FUZZ_ITERS ?? 250);
const SEED = Number(process.env.FUZZ_SEED ?? 20261224);
const LIMIT_MS = 10_000; // inputs are small: anything near this is a hang, not load

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (n: number) => Math.floor(next() * n);
  return { next, int, pick: <T>(xs: readonly T[]) => xs[int(xs.length)] };
}
type R = ReturnType<typeof rng>;

function mutateBytes(b: Uint8Array, r: R): Uint8Array {
  let x = b.slice();
  for (let k = 0, n = 1 + r.int(4); k < n; k++) {
    const op = r.int(6), i = x.length ? r.int(x.length) : 0;
    if (op === 0 && x.length) x[i] ^= 1 << r.int(8);
    else if (op === 1 && x.length) x[i] = r.pick([0, 0xff, 0x7f, 0x80, r.int(256)]);
    else if (op === 2) x = x.slice(0, i);
    else if (op === 3) { const add = Array.from({ length: 1 + r.int(16) }, () => r.int(256)); x = new Uint8Array([...x.slice(0, i), ...add, ...x.slice(i)]); }
    else if (op === 4 && x.length) { const j = Math.min(x.length, i + 1 + r.int(64)); x = new Uint8Array([...x.slice(0, j), ...x.slice(i, j), ...x.slice(j)]); }
    else if (op === 5 && x.length) { const j = Math.min(x.length, i + 1 + r.int(64)); x = new Uint8Array([...x.slice(0, i), ...x.slice(j)]); }
  }
  return x;
}

/** Text mutations aimed at XML and JSON: cut, duplicate or swap pieces, insert odd markup, entities, quotes. */
const BITS = ['<', '>', '"', "'", '/>', '</', '<!--', '-->', '<![CDATA[', ']]>', '&', '&#x0;', '&#1114112;', '&#xD800;', '&amp', '<w:t>', '</w:t>', '<a:t>', '<c r="A1" t="s"><v>99999</v></c>', '<v>-1</v>', '<v>1e308</v>', 'r:id="x"', 'Target="../../../x"', 'Target="/"', ':', '\u0000', '\ud800', '\u202e', '{', '}', '[', ']', ',', 'null', '1e400', '"__proto__"', '"constructor"'];
function mutateText(s: string, r: R): string {
  let x = s;
  for (let k = 0, n = 1 + r.int(4); k < n; k++) {
    const i = x.length ? r.int(x.length) : 0, j = Math.min(x.length, i + 1 + r.int(80)), op = r.int(5);
    if (op === 0) x = x.slice(0, i) + r.pick(BITS) + x.slice(i);
    else if (op === 1) x = x.slice(0, i) + x.slice(j);
    else if (op === 2) x = x.slice(0, j) + x.slice(i, j).repeat(1 + r.int(20)) + x.slice(j);
    else if (op === 3) x = x.slice(0, i);
    else { const a = r.int(x.length + 1), b = r.int(x.length + 1); const [p, q] = a < b ? [a, b] : [b, a]; const m = Math.min(q, p + 60); x = x.slice(0, p) + x.slice(m, q) + x.slice(p, m) + x.slice(q); }
  }
  return x;
}

const ODD: unknown[] = [null, 0, -1, 1.5, NaN, 2 ** 53, 1e308, '', 'x'.repeat(70), '../x', '__proto__', [], [0], [null], {}, { a: 1 }, true, false, '2099-01-01T00:00:00Z', 'not a date'];
function mutateTree(v: any, r: R): any {
  const root = structuredClone(v);
  const paths: (string | number)[][] = [];
  const walk = (x: any, p: (string | number)[]) => { paths.push(p); if (x && typeof x === 'object') for (const k of Object.keys(x)) walk(x[k], [...p, Array.isArray(x) ? Number(k) : k]); };
  walk(root, []);
  for (let k = 0, n = 1 + r.int(3); k < n; k++) {
    const p = r.pick(paths); if (!p.length) continue;
    let o: any = root; for (const s of p.slice(0, -1)) { o = o?.[s]; if (!o || typeof o !== 'object') break; }
    if (!o || typeof o !== 'object') continue;
    const key = p[p.length - 1], op = r.int(4);
    if (op === 0) o[key] = structuredClone(r.pick(ODD));
    else if (op === 1) { if (Array.isArray(o)) o.splice(Number(key), 1); else delete o[key]; }
    else if (op === 2) { if (Array.isArray(o)) o.push(structuredClone(o[Number(key)] ?? structuredClone(r.pick(ODD)))); else o[r.pick(['extra', 'mapping', 'chat_messages', 'messages', 'verify', 'doc', 'ttl', 'expiresAt', 'current_node', 'parent'])] = structuredClone(r.pick(ODD)); }
    else if (typeof o[key] === 'string') o[key] = mutateText(o[key], r);
  }
  return root;
}

// ---- zips ----
interface ZipFile { name: string; data: Uint8Array }
function unzip(b: Uint8Array): ZipFile[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let end = b.length - 22; while (v.getUint32(end, true) !== 0x06054b50) end--;
  const out: ZipFile[] = []; let p = v.getUint32(end + 16, true);
  for (let i = 0, n = v.getUint16(end + 10, true); i < n; i++) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), at = v.getUint32(p + 42, true);
    const name = Buffer.from(b.subarray(p + 46, p + 46 + nl)).toString();
    const from = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), raw = b.subarray(from, from + size);
    out.push({ name, data: method === 8 ? new Uint8Array(inflateRawSync(raw)) : raw.slice() });
    p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return out;
}
function zip(files: ZipFile[], store = false): Uint8Array {
  const local: Buffer[] = [], dir: Buffer[] = []; let at = 0;
  for (const { name, data: raw } of files) {
    const data = store ? Buffer.from(raw) : deflateRawSync(raw), n = Buffer.from(name);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(store ? 0 : 8, 8); l.writeUInt32LE(data.length, 18); l.writeUInt32LE(raw.length, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(store ? 0 : 8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    local.push(l, n, data); dir.push(c, n); at += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...local, d, e]));
}
const te = new TextEncoder(), td = new TextDecoder();
const f = (name: string, s: string): ZipFile => ({ name, data: te.encode(s) });

const T = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rel = (list: [string, string, string][]) => `<Relationships>${list.map(([id, type, to]) => `<Relationship Id="${id}" Type="${T}/${type}" Target="${to}"/>`).join('')}</Relationships>`;
const sp = (t: string, more = '') => `<p:sp><p:spPr><a:xfrm><a:off x="10" y="10"/><a:ext cx="1000" cy="500"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:rPr sz="1800"${more}/><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sp>`;
const DECK = zip([
  f('_rels/.rels', rel([['r', 'officeDocument', 'ppt/presentation.xml']])),
  f('ppt/presentation.xml', '<p:presentation><p:sldMasterIdLst><p:sldMasterId id="1" r:id="m"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="s0"/><p:sldId id="257" r:id="s1"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
  f('ppt/_rels/presentation.xml.rels', rel([['m', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['s0', 'slide', 'slides/slide2.xml'], ['s1', 'slide', 'slides/slide1.xml']])),
  f('ppt/slideMasters/slideMaster1.xml', '<p:sldMaster><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree/></p:cSld><p:clrMap bg1="lt1" tx1="dk1"/></p:sldMaster>'),
  f('ppt/slideMasters/_rels/slideMaster1.xml.rels', rel([['t', 'theme', '../theme/theme1.xml']])),
  f('ppt/theme/theme1.xml', '<a:theme><a:clrScheme><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1></a:clrScheme></a:theme>'),
  f('ppt/slideLayouts/slideLayout1.xml', '<p:sldLayout><p:cSld><p:spTree/></p:cSld></p:sldLayout>'),
  f('ppt/slideLayouts/_rels/slideLayout1.xml.rels', rel([['m', 'slideMaster', '../slideMasters/slideMaster1.xml']])),
  f('ppt/slides/slide2.xml', `<p:sld><p:cSld><p:spTree>${sp('First &amp; title')}${sp('tiny', ' sz="100"')}</p:spTree></p:cSld></p:sld>`),
  f('ppt/slides/_rels/slide2.xml.rels', rel([['l', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['n', 'notesSlide', '../notesSlides/notesSlide0.xml'], ['d', 'diagramData', '../diagrams/data0.xml']])),
  f('ppt/notesSlides/notesSlide0.xml', `<p:notes><p:cSld><p:spTree>${sp('a note')}</p:spTree></p:cSld></p:notes>`),
  f('ppt/diagrams/data0.xml', '<dgm:dataModel><dgm:ptLst><dgm:pt><dgm:t><a:p><a:r><a:t>smart</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>'),
  f('ppt/slides/slide1.xml', `<p:sld show="0"><p:cSld><p:spTree>${sp('Second')}<p:graphicFrame><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>cell</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></p:graphicFrame></p:spTree></p:cSld></p:sld>`),
  f('ppt/slides/_rels/slide1.xml.rels', rel([['l', 'slideLayout', '../slideLayouts/slideLayout1.xml']])),
]);
const fixture = (n: string) => new Uint8Array(fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));
const OFFICE: { name: string; bytes: Uint8Array }[] = [
  { name: 'report.docx', bytes: fixture('report.docx') },
  { name: 'book.xlsx', bytes: fixture('book.xlsx') },
  { name: 'book-resaved.xlsx', bytes: fixture('book-resaved.xlsx') },
  { name: 'deck.pptx', bytes: DECK },
];

// ---- invariant 1 + 2 ----
const INTERNAL = /undefined|null|is not a function|is not iterable|of undefined|Offset is outside|out of range|Invalid (array|typed array|code point|time value)|Maximum call stack|Unexpected token|JSON|NaN|\[object /;
const failures: string[] = [];
const stats = { ok: 0, err: 0, msgs: new Map<string, number>() };
afterAll(() => { if (process.env.FUZZ_STATS) fs.writeFileSync(process.env.FUZZ_STATS, JSON.stringify({ ok: stats.ok, err: stats.err, msgs: [...stats.msgs].sort((a, b) => b[1] - a[1]).slice(0, 40) }, null, 1)); });
async function run<T>(what: string, sample: () => string, fn: () => Promise<T>, check?: (v: T) => void, ok?: (e: Error) => boolean): Promise<void> {
  const t0 = performance.now();
  let v: T | undefined, err: unknown;
  try { v = await fn(); } catch (e) { err = e; }
  const ms = performance.now() - t0;
  const fail = (why: string) => { if (failures.length < 20) failures.push(`${what}: ${why}\n  input: ${sample().slice(0, 400)}`); };
  if (ms > LIMIT_MS) fail(`took ${Math.round(ms)} ms`);
  if (err === undefined) stats.ok++; else { stats.err++; const m = String((err as any)?.message ?? err).slice(0, 90); stats.msgs.set(m, (stats.msgs.get(m) ?? 0) + 1); }
  if (err !== undefined) {
    if (!(err instanceof Error)) return fail(`threw a non-Error: ${String(err)}`);
    if (err.constructor !== Error && !(ok?.(err))) return fail(`threw ${err.constructor.name}: ${err.message}`);
    if (!err.message || INTERNAL.test(err.message) || !/[.?]$/.test(err.message)) return fail(`message not for users: ${err.message}`);
    return;
  }
  try { check?.(v as T); } catch (e) { fail(`bad result: ${(e as Error).message}`); }
}
const isStr = (x: unknown, what: string) => { if (typeof x !== 'string') throw new Error(`${what} is ${typeof x}`); };

describe(`file fuzz (seed ${SEED}, ${ITERS} inputs per target)`, () => {
  it('the originals read cleanly (so mutations start from real files)', async () => {
    for (const o of OFFICE) {
      const d = await readDocument(new File([o.bytes as BlobPart], o.name));
      expect(d.text.length, o.name).toBeGreaterThan(0);
    }
  });

  it('Office files, byte mutations of the zip: plain messages only, within the time limit', async () => {
    const r = rng(SEED);
    for (let i = 0; i < ITERS; i++) {
      const o = r.pick(OFFICE), b = mutateBytes(o.bytes, r);
      await run(`bytes ${o.name} #${i}`, () => Buffer.from(b.subarray(0, 64)).toString('hex'), () => readDocument(new File([b as BlobPart], o.name)), (d) => isStr(d.text, 'text'));
    }
    expect(failures).toEqual([]);
  }, 600_000);

  it('Office files, mutations of the XML inside (re-zipped): plain messages only, within the time limit', async () => {
    const r = rng(SEED + 1);
    const parts = OFFICE.map((o) => ({ ...o, files: unzip(o.bytes) }));
    for (let i = 0; i < ITERS * 2; i++) {
      const o = r.pick(parts);
      const files = o.files.map((x) => ({ ...x }));
      for (let k = 0, n = 1 + r.int(2); k < n; k++) {
        const j = r.int(files.length), op = r.int(10);
        if (op === 0) files.splice(j, 1);
        else if (op === 1) files.push({ ...files[j] }); // the same name twice
        else if (op === 2) files[j] = { ...files[j], name: mutateText(files[j].name, r) };
        else files[j] = { ...files[j], data: te.encode(mutateText(td.decode(files[j].data), r)) };
      }
      const b = zip(files, r.int(4) === 0);
      await run(`xml ${o.name} #${i}`, () => files.map((x) => x.name).join(','), () => readDocument(new File([b as BlobPart], o.name)), (d) => { isStr(d.text, 'text'); if (d.fullText !== undefined) isStr(d.fullText, 'fullText'); });
    }
    expect(failures).toEqual([]);
  }, 600_000);

  // ---- chat exports ----
  const msg = (role: string, parts: unknown[], t: number, more: any = {}) => ({ author: { role }, content: { content_type: 'text', parts }, create_time: t, recipient: 'all', ...more });
  const gpt = { title: 'Trip', conversation_id: 'c1', create_time: 1750000000, update_time: 1750000500, current_node: 'n3', mapping: {
    root: { id: 'root', message: null, parent: null, children: ['n0'] },
    n0: { id: 'n0', message: msg('user', ['Where to go?'], 1750000001), parent: 'root', children: ['n1'] },
    n1: { id: 'n1', message: msg('assistant', ['Rome \ue200cite\ue202turn0\ue201.'], 1750000002), parent: 'n0', children: ['n2', 'old'] },
    n2: { id: 'n2', message: msg('user', [{ content_type: 'image_asset_pointer' }, 'And this?'], 1750000003, { content: { content_type: 'multimodal_text', parts: [{ content_type: 'image_asset_pointer' }, 'And this?'] } }), parent: 'n1', children: ['n3'] },
    n3: { id: 'n3', message: msg('assistant', ['Oslo\u30104:1\u2020source\u3011.'], 1750000004), parent: 'n2', children: [] },
    old: { id: 'old', message: msg('assistant', ['other'], 1750000005), parent: 'n1', children: [] },
  } };
  const claude = { uuid: 'u1', name: 'Sum', created_at: '2026-01-02T10:00:00Z', updated_at: '2026-01-02T10:05:00Z', chat_messages: [
    { sender: 'human', text: 'Sum up', content: [{ type: 'text', text: 'Sum up' }], created_at: '2026-01-02T10:00:00Z', attachments: [{ file_name: 'a.txt', extracted_content: 'long text' }], files: [{ file_name: 'p.png' }] },
    { sender: 'assistant', text: 'x', content: [{ type: 'thinking', thinking: 'h' }, { type: 'text', text: 'Short.' }], created_at: '2026-01-02T10:01:00Z', attachments: [], files: [] },
  ] };
  const EXPORTS: unknown[] = [[gpt], [claude], { conversations: [gpt, claude] }];
  const checkFound = (x: Awaited<ReturnType<typeof readExport>>) => {
    for (const c of x.chats) { isStr(c.id, 'id'); isStr(c.title, 'title'); for (const m of c.messages) isStr(m.content, 'content'); }
  };

  it('chat exports, JSON tree and text mutations (plain and zipped): plain messages only', async () => {
    const r = rng(SEED + 2);
    for (let i = 0; i < ITERS * 2; i++) {
      const base = r.pick(EXPORTS);
      let text = JSON.stringify(mutateTree(base, r));
      if (r.int(3) === 0) text = mutateText(text, r);
      const asZip = r.int(3) === 0;
      const blob = new Blob([(asZip ? zip([f(r.pick(['conversations.json', 'x/conversations.json', 'other.json']), text)], r.int(2) === 0) : text) as BlobPart]);
      await run(`export${asZip ? ' zip' : ''} #${i}`, () => text, () => readExport(blob, 'm', 1766000000000), checkFound);
    }
    expect(failures).toEqual([]);
  }, 600_000);

  it('chat exports, byte mutations of a zipped export: plain messages only', async () => {
    const r = rng(SEED + 3);
    const z = zip([f('conversations.json', JSON.stringify([gpt, claude]))]);
    for (let i = 0; i < ITERS; i++) {
      const b = mutateBytes(z, r);
      await run(`export bytes #${i}`, () => Buffer.from(b.subarray(0, 64)).toString('hex'), () => readExport(new Blob([b as BlobPart]), 'm', 1766000000000), checkFound);
    }
    expect(failures).toEqual([]);
  }, 600_000);

  // ---- backups ----
  const chat = (id: string, at: string, more: any = {}) => ({ id, title: 't' + id, model: 'm', createdAt: at, updatedAt: at, ttl: null, messages: [{ role: 'user', content: 'hello ' + id, at }, { role: 'assistant', content: 'hi', at, verify: { state: 'verified', summary: 's', provider: 'p', verifiedAt: at } }], ...more });
  const plain = { kind: 'r0-chat-export', v: 1, exportedAt: '2026-12-19T00:00:00Z', chats: [chat('aa', '2026-12-01'), chat('bb', '2026-12-02', { folderId: 'f1', pinned: true })], personas: [{ id: 'p1', name: 'P', prompt: 'x' }] };
  const inner = { exportedAt: '2026-12-19T00:00:00Z', chats: plain.chats, index: plain.chats.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, ttl: null })), folders: [{ id: 'f1', name: 'Work' }], personas: plain.personas, addresses: [{ id: 'a1', name: 'Me', address: '0x' + '1'.repeat(40) }], memories: [{ id: 'm1', text: 'likes tea', at: '2026-12-01' }], credits: { issuerKey: 'k', tokens: ['t1'] } };
  const cur = { index: [], folders: [], personas: [] };
  const okBackup = (e: Error) => e instanceof backup.BackupError;

  it('backup files (plain export), tree and text mutations: BackupError only, and what opens merges', async () => {
    const r = rng(SEED + 4);
    for (let i = 0; i < ITERS * 2; i++) {
      let text = JSON.stringify(mutateTree(plain, r));
      if (r.int(3) === 0) text = mutateText(text, r);
      await run(`backup plain #${i}`, () => text, async () => { const d = await backup.open(text, ''); backup.merge(cur, d, 'k'); return d; }, (d) => { for (const c of d.chats) isStr(c.id, 'id'); }, okBackup);
    }
    expect(failures).toEqual([]);
  }, 600_000);

  it('backup files (encrypted, valid key), mutated content: BackupError only, and what opens merges', async () => {
    const r = rng(SEED + 5);
    // One real encryption; the content inside is swapped for mutated JSON sealed under the same settings.
    const n = Math.max(8, Math.floor(ITERS / 10));
    for (let i = 0; i < n; i++) {
      const d0 = mutateTree(inner, r);
      const sealed = await backup.seal(d0, 'correct horse battery', { kdf: { N: 2 ** 14, r: 8, p: 1 } });
      const text = JSON.stringify(sealed);
      await run(`backup sealed #${i}`, () => JSON.stringify(d0), async () => { const d = await backup.open(text, 'correct horse battery'); backup.merge(cur, d, 'k'); return d; }, (d) => { for (const c of d.chats) isStr(c.id, 'id'); }, okBackup);
    }
    expect(failures).toEqual([]);
  }, 600_000);
});
