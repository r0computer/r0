// U-pptx, U-anytext: PowerPoint presentations and text files with any name, read on the device.
import { describe, it, expect } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { readDocument, kindOf, docSummary, looksLikeText } from '../src/lib/docs.ts';
import { readPptx } from '../src/lib/pptx.ts';

const enc = (s: string) => new TextEncoder().encode(s);
function zip(files: [string, string][]): Uint8Array {
  const local: Buffer[] = [], dir: Buffer[] = []; let at = 0;
  for (const [name, body] of files) {
    const raw = enc(body), data = deflateRawSync(raw), n = Buffer.from(name);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt32LE(data.length, 18); l.writeUInt32LE(raw.length, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    local.push(l, n, data); dir.push(c, n); at += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...local, d, e]));
}
const T = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rel = (list: [string, string, string][]) => `<Relationships>${list.map(([id, type, to]) => `<Relationship Id="${id}" Type="${T}/${type}" Target="${to}"/>`).join('')}</Relationships>`;
interface S { xml: string; attrs?: string; notes?: string; diagram?: string }
interface O { master?: string; layout?: string; lt1?: string; map?: string }
/** Slides are listed in the order given, but stored under other numbers, as PowerPoint does after slides were moved. */
function deck(slides: S[], o: O = {}): Uint8Array {
  const n = slides.length, no = (i: number) => n - i;
  return zip([
    ['_rels/.rels', rel([['r', 'officeDocument', 'ppt/presentation.xml']])],
    ['ppt/presentation.xml', `<p:presentation><p:sldMasterIdLst><p:sldMasterId id="1" r:id="m"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="s${i}"/>`).join('')}</p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`],
    ['ppt/_rels/presentation.xml.rels', rel([['m', 'slideMaster', 'slideMasters/slideMaster1.xml'], ...slides.map((_, i) => [`s${i}`, 'slide', `slides/slide${no(i)}.xml`] as [string, string, string])])],
    ['ppt/slideMasters/slideMaster1.xml', `<p:sldMaster><p:cSld>${o.master ?? '<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>'}<p:spTree/></p:cSld><p:clrMap bg1="${o.map ?? 'lt1'}" tx1="dk1"/></p:sldMaster>`],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', rel([['t', 'theme', '../theme/theme1.xml']])],
    ['ppt/theme/theme1.xml', `<a:theme><a:clrScheme><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="${o.lt1 ?? 'FFFFFF'}"/></a:lt1></a:clrScheme></a:theme>`],
    ['ppt/slideLayouts/slideLayout1.xml', `<p:sldLayout><p:cSld>${o.layout ?? ''}<p:spTree/></p:cSld></p:sldLayout>`],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', rel([['m', 'slideMaster', '../slideMasters/slideMaster1.xml']])],
    ...slides.flatMap((s, i): [string, string][] => [
      [`ppt/slides/slide${no(i)}.xml`, `<?xml version="1.0"?><p:sld ${s.attrs ?? ''}><p:cSld>${s.xml}</p:cSld></p:sld>`],
      [`ppt/slides/_rels/slide${no(i)}.xml.rels`, rel([['l', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ...(s.notes ? [['n', 'notesSlide', `../notesSlides/notesSlide${i}.xml`] as [string, string, string]] : []), ...(s.diagram ? [['d', 'diagramData', `../diagrams/data${i}.xml`] as [string, string, string]] : [])])],
      ...(s.notes ? [[`ppt/notesSlides/notesSlide${i}.xml`, `<p:notes><p:cSld><p:spTree>${s.notes}</p:spTree></p:cSld></p:notes>`] as [string, string]] : []),
      ...(s.diagram ? [[`ppt/diagrams/data${i}.xml`, s.diagram] as [string, string]] : []),
    ]),
  ]);
}
const r = (t: string, pr = '') => `<a:r><a:rPr lang="en-US"${pr.startsWith('<') ? '>' + pr + '</a:rPr>' : ' ' + pr + '/>'}<a:t>${t}</a:t></a:r>`;
const p = (x: string, pr = '') => `<a:p>${pr}${x}</a:p>`;
const sp = (body: string, o: { ph?: string; at?: [number, number, number, number]; pr?: string; c?: string } = {}) => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="x" ${o.c ?? ''}/><p:cNvSpPr/><p:nvPr>${o.ph ? `<p:ph type="${o.ph}"/>` : ''}</p:nvPr></p:nvSpPr><p:spPr>${o.at ? `<a:xfrm><a:off x="${o.at[0]}" y="${o.at[1]}"/><a:ext cx="${o.at[2]}" cy="${o.at[3]}"/></a:xfrm>` : ''}${o.pr ?? ''}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${body}</p:txBody></p:sp>`;
const tree = (x: string) => `<p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${x}</p:spTree>`;
const white = '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>';
const file = (b: Uint8Array | string, name: string, type = '') => new File([b as BlobPart], name, { type });

describe('PowerPoint presentations (U-pptx)', () => {
  it('reads slides in their order with titles, lists, tables, SmartArt and notes; no page numbers', async () => {
    const b = deck([
      { xml: tree(sp(p(r('Quarterly') + '<a:br/>' + r('review &amp; plan')), { ph: 'ctrTitle' }) + sp(p(r('İzmir ') + r('office')), { ph: 'subTitle' }) + sp(p('<a:fld id="{1}" type="slidenum"><a:rPr/><a:t>1</a:t></a:fld>'), { ph: 'sldNum' })), notes: sp(p(r('Say hello.')), { ph: 'body' }) + sp(p('<a:fld type="slidenum"><a:t>1</a:t></a:fld>'), { ph: 'sldNum' }) },
      { xml: tree(sp(p(r('Results')), { ph: 'title' }) + sp(p(r('Up 12%'), '<a:pPr><a:buChar char="•"/></a:pPr>') + p('') + p(r('Costs fell'), '<a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr>'))
        + `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="t"/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="5" cy="5"/></p:xfrm><a:graphic><a:tbl>${[['City', 'Total'], ['Ankara', '42']].map((row) => `<a:tr h="1">${row.map((c) => `<a:tc><a:txBody>${p(r(c))}</a:txBody></a:tc>`).join('')}</a:tr>`).join('')}</a:tbl></a:graphic></p:graphicFrame>`),
        diagram: `<dgm:dataModel><dgm:ptLst><dgm:pt><dgm:t>${p(r('Step one'))}</dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>` },
      { xml: tree('<p:pic/>') },
    ]);
    const x = await readPptx(b);
    expect(x.visible).toBe('Slide 1: Quarterly review & plan\nİzmir office\nSpeaker notes:\nSay hello.\n\nSlide 2: Results\n- Up 12%\n- Costs fell\nCity | Total\nAnkara | 42\nStep one');
    expect(x).toMatchObject({ kinds: [], hidden: [], slides: 3, notes: 1, more: false });
    const d = await readDocument(file(b, 'deck.pptx'));
    expect(d.kind).toBe('pptx'); expect(d.hidden).toBeUndefined();
    expect(docSummary(d)).toMatch(/^3 slides · with speaker notes · \d+ characters$/);
  });
  it('what is not shown when presenting is left out and reported', async () => {
    const x = await readPptx(deck([
      { xml: tree(sp(p(r('Shown'))) + sp(p(r('white words', white))) + sp(p(r('theme white', '<a:solidFill><a:schemeClr val="bg1"/></a:solidFill>'))) + sp(p(r('tiny words', 'sz="100"')))
        + sp(p(r('see-through', '<a:solidFill><a:srgbClr val="112233"><a:alpha val="0"/></a:srgbClr></a:solidFill>')))
        + sp(p(r('switched off')), { c: 'hidden="1"' }) + sp(p(r('beside')), { at: [-3000, 0, 2000, 100] }) + sp(p(r('grey', '<a:solidFill><a:schemeClr val="bg1"><a:lumMod val="50000"/></a:schemeClr></a:solidFill>'))) + sp(p(r('half out')), { at: [-3000, 0, 4000, 100] })) },
      { attrs: 'show="0"', xml: tree(sp(p(r('Secret slide')), { ph: 'title' })) },
      { xml: tree(sp(p(r('Last')), { ph: 'title' })) },
    ]));
    expect(x.visible).toBe('Slide 1\nShown\ngrey\nhalf out\n\nSlide 3: Last');
    expect(x.hidden).toEqual(['white words', 'theme white', 'tiny words', 'see-through', 'switched off', 'beside', 'Slide 2\nSecret slide']);
    expect([...x.kinds].sort()).toEqual(['invisible', 'marked', 'offpage', 'tiny', 'white']);
    expect(x.all).toContain('Secret slide');
  });
  it('white text that people can read is never taken for hidden', async () => {
    const w = sp(p(r('Bright title', white)), { ph: 'title' }), kept = async (s: S, o: O = {}) => { const x = await readPptx(deck([s], o)); expect(x.visible).toBe('Slide 1: Bright title'); expect(x.kinds).toEqual([]); };
    const dark = '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="000040"/></a:solidFill></p:bgPr></p:bg>', picture = '<p:bg><p:bgPr><a:blipFill><a:blip r:embed="p"/></a:blipFill></p:bgPr></p:bg>';
    await kept({ xml: dark + tree(w) });
    await kept({ xml: picture + tree(w) });
    await kept({ xml: tree(w) }, { layout: dark });
    await kept({ xml: tree(w) }, { master: dark });
    await kept({ xml: tree(w) }, { map: 'dk1' }); // a dark theme
    await kept({ xml: tree(w) }, { lt1: '223344' });
    await kept({ xml: tree(w) }, { master: '' }); // nothing said about the background
    await kept({ xml: tree('<p:pic/>' + w) });
    await kept({ xml: tree(sp('', { pr: '<a:solidFill><a:srgbClr val="000000"/></a:solidFill>' }) + w) });
    await kept({ xml: tree(`<p:sp><p:style><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef></p:style></p:sp>` + w) });
    // a white outline or an outline-only shape does not make the text white
    const y = await readPptx(deck([{ xml: tree(sp(p(r('Outlined', `<a:ln w="1">${white}</a:ln>`)))) }]));
    expect(y.visible).toBe('Slide 1\nOutlined');
  });
  it('the fill of a run is judged as a whole, as real programs write it (U-pptxreal)', async () => {
    const x = (v: string, more = '') => `<a:srgbClr val="${v}">${more}</a:srgbClr>`, grad = (...c: string[]) => `<a:gradFill><a:gsLst>${c.map((y, i) => `<a:gs pos="${i}">${y}</a:gs>`).join('')}</a:gsLst></a:gradFill>`;
    const see = async (pr: string) => { const y = await readPptx(deck([{ xml: tree(sp(p(r('word', pr)))) }])); return y.visible ? (y.kinds.length ? 'both' : 'shown') : y.kinds.join(); };
    // LibreOffice writes a white underline fill beside black text: three visible lines of a real file were dropped
    expect(await see(`<a:solidFill>${x('000000')}</a:solidFill><a:uFill>${white}</a:uFill>`)).toBe('shown');
    expect(await see(`<a:solidFill>${x('000000')}</a:solidFill><a:uLn>${white}</a:uLn>`)).toBe('shown');
    expect(await see(grad(x('FFFFFF'), x('204080')))).toBe('shown');
    expect(await see(grad(x('204080'), x('204080', '<a:alpha val="0"/>')))).toBe('shown');
    expect(await see('<a:ln><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln><a:noFill/>')).toBe('shown'); // outline letters
    expect(await see(`<a:ln><a:noFill/></a:ln><a:solidFill>${x('000000')}</a:solidFill>`)).toBe('shown');
    // and what really cannot be seen
    expect(await see(`<a:solidFill>${x('FFFFFF')}</a:solidFill><a:uFill><a:solidFill>${x('000000')}</a:solidFill></a:uFill>`)).toBe('white');
    expect(await see(grad(x('FFFFFF'), x('FFFFFF')))).toBe('white');
    for (const c of ['<a:prstClr val="white"/>', '<a:sysClr val="window" lastClr="FFFFFF"/>', '<a:scrgbClr r="100000" g="100000" b="100000"/>', '<a:hslClr hue="0" sat="0" lum="100000"/>']) expect(await see(`<a:solidFill>${c}</a:solidFill>`)).toBe('white');
    expect(await see('<a:noFill/>')).toBe('invisible');
    expect(await see('<a:ln><a:noFill/></a:ln><a:noFill/>')).toBe('invisible');
    expect(await see(grad(x('204080', '<a:alpha val="0"/>'), x('204080', '<a:alpha val="0%"/>')))).toBe('invisible');
  });
  it('keeps the levels of a list, and says when a file was cut off', async () => {
    const at = (l: number) => `<a:pPr lvl="${l}"/>`;
    const b = deck([{ xml: tree(sp(p(r('Plan'), at(0)) + p(r('first'), at(1)) + p(r('detail'), '<a:pPr lvl="2"><a:buChar char="x"/></a:pPr>') + p(r('next')))) }]);
    expect((await readPptx(b)).visible).toBe('Slide 1\nPlan\n  first\n    - detail\nnext');
    await expect(readPptx(b.slice(0, b.length - 400))).rejects.toThrow('This presentation is incomplete: the end of the file is missing.');
  });
  it('refuses with a plain sentence what it cannot read', async () => {
    await expect(readPptx(zip([['a.txt', 'x']]))).rejects.toThrow('This is not a PowerPoint presentation (.pptx).');
    await expect(readPptx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, ...new Array(40).fill(0)]))).rejects.toThrow(/password-protected, or it is in the old .ppt/);
    await expect(readPptx(deck([]))).rejects.toThrow(/no slides/);
    await expect(readDocument(file(deck([{ xml: tree('<p:pic/>') }]), 'a.pptx'))).rejects.toThrow(/slides may be pictures/);
    await expect(readDocument(file('x', 'old.ppt'))).rejects.toThrow(/Save the file as \.pptx or PDF/);
    expect(kindOf('a.ppsx', '')).toBe('pptx');
  });
  it('damaged or made-up files end quickly, never with a raw error', async () => {
    const b = deck([{ xml: tree(sp(p(r('x'.repeat(200))))) , notes: sp(p(r('n'))) }]);
    const t = Date.now();
    for (let i = 0; i < 300; i++) {
      const c = b.slice(); for (let k = 0; k < 4; k++) c[(i * 7919 + k * 104729) % c.length] = (i * 31 + k) & 255;
      await readPptx(c).catch((e) => expect(e.message).toMatch(/^This (is not|presentation|browser)/));
    }
    const deep = '<p:grpSp>'.repeat(20_000) + sp(p(r('deep'))) ;
    expect((await readPptx(deck([{ xml: tree(deep) }]))).visible).toContain('deep');
    expect(Date.now() - t).toBeLessThan(8000);
  });
});

describe('text files with any name (U-anytext)', () => {
  it('code and settings are read, whatever the extension', async () => {
    for (const n of ['app.rb', 'index.php', 'Main.kt', 'Dockerfile', 'x.unknown']) expect((await readDocument(file('puts "hi"\n', n))).text).toBe('puts "hi"');
    expect((await readDocument(file(new Uint8Array([0xff, 0xfe, 0x68, 0, 0x69, 0]), 'notes.dat'))).text).toBe('hi');
  });
  it('other files are still refused', async () => {
    const noise = new Uint8Array(5000).map((_, i) => (i * 7 + (i >> 3) * 13) & 255);
    expect(looksLikeText(noise)).toBe(false);
    await expect(readDocument(file(noise, 'photo.raw'))).rejects.toThrow(/Only PDF, Word/);
    await expect(readDocument(file('x', 'a.odt'))).rejects.toThrow(/\.docx or PDF/);
  });
});
