// U-xlsx: Excel workbooks read on the device.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { readDocument, kindOf, docSummary } from '../src/lib/docs.ts';
import { readXlsx, readFormat, serialDate, MAX_SHEET_TEXT } from '../src/lib/xlsx.ts';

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
const STYLES = `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode=";;;"/></numFmts>
<fonts><font><color theme="1"/></font><font><color rgb="FFFFFFFF"/></font></fonts><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F4E78"/></patternFill></fill></fills>
<cellStyleXfs><xf numFmtId="0" fontId="1"/></cellStyleXfs><cellXfs><xf numFmtId="0" fontId="0" fillId="0"/><xf numFmtId="164" fontId="0" fillId="0"/><xf numFmtId="10" fontId="0" fillId="0"/><xf numFmtId="165" fontId="0" fillId="0"/><xf numFmtId="0" fontId="1" fillId="0"/><xf numFmtId="0" fontId="1" fillId="1"/></cellXfs></styleSheet>`;
function book(sheets: { name: string; xml: string; state?: string }[], o: { strings?: string; d1904?: boolean; styles?: string } = {}) {
  return zip([
    ['_rels/.rels', `<Relationships><Relationship Id="r" Type="${T}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<workbook>${o.d1904 ? '<workbookPr date1904="1"/>' : ''}<sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" ${s.state ? `state="${s.state}"` : ''} r:id="s${i}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<Relationships>${sheets.map((_, i) => `<Relationship Id="s${i}" Type="${T}/worksheet" Target="worksheets/sheet${i}.xml"/>`).join('')}<Relationship Id="x" Type="${T}/styles" Target="/xl/styles.xml"/><Relationship Id="y" Type="${T}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`],
    ['xl/styles.xml', o.styles ?? STYLES], ['xl/sharedStrings.xml', `<sst>${o.strings ?? ''}</sst>`],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i}.xml`, `<worksheet>${s.xml}</worksheet>`] as [string, string]),
  ]);
}
const file = (b: Uint8Array, name = 'a.xlsx') => new File([b as BlobPart], name);

describe('U-xlsx', () => {
  it('reads strings, numbers, dates, percentages, formulas and keeps empty cells in place', async () => {
    const x = await readXlsx(book([{ name: 'Q1 &amp; Q2', xml: `<sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="inlineStr"><is><t>Note</t></is></c></row>
      <row r="2"><c r="A2" s="1"><v>46377</v></c><c r="B2"><v>0.30000000000000004</v></c><c r="C2" s="2"><v>0.1234</v></c><c r="D2"><f>SUM(A1:A2)</f><v>7</v></c></row>
      <row r="3"><c r="B3" t="b"><v>1</v></c><c r="C3" t="e"><v>#DIV/0!</v></c><c r="D3"><f>A1&amp;"x"</f></c></row></sheetData>` }],
      { strings: '<si><t>Date</t></si><si><r><t>Am</t></r><r><t xml:space="preserve">ount\n(net)</t></r><rPh><t>aid</t></rPh></si>' }));
    expect(x.visible).toBe('Sheet: Q1 & Q2\nDate | Amount / (net) |  | Note\n2026-12-21 | 0.3 | 12.34% | 7\n | TRUE | #DIV/0! | =A1&"x"');
    expect(x.kinds).toEqual([]); expect(x.sheets).toBe(1); expect(x.more).toBe(false);
  });
  it('finds hidden sheets, rows, columns, white text and cells that show nothing; white on a fill is ordinary', async () => {
    const c = (ref: string, t: string, s = 0) => `<c r="${ref}" s="${s}" t="str"><v>${t}</v></c>`;
    const d = await readDocument(file(book([
      { name: 'Seen', xml: `<cols><col min="3" max="3" hidden="1"/></cols><sheetData><row r="1">${c('A1', 'Header', 5)}${c('B1', 'plain')}${c('C1', 'HIDCOL')}</row><row r="2" hidden="1">${c('A2', 'HIDROW')}</row><row r="3">${c('A3', 'WHITE', 4)}${c('B3', 'NOSHOW', 3)}${c('D3', 'kept')}</row></sheetData>` },
      { name: 'Gone', state: 'veryHidden', xml: `<sheetData><row r="1">${c('A1', 'HIDSHEET')}</row></sheetData>` }])));
    expect(d.text).toBe('Sheet: Seen\nHeader | plain\n |  |  | kept');
    for (const w of ['HIDCOL', 'HIDROW', 'WHITE', 'NOSHOW', 'HIDSHEET']) { expect(d.hidden!.text).toContain(w); expect(d.fullText).toContain(w); }
    expect(d.hidden!.kinds.sort()).toEqual(['marked', 'white']);
    expect(docSummary(d)).toMatch(/^2 sheets · /);
  });
  it('number formats and day numbers as Excel shows them', () => {
    expect(readFormat('dd/mm/yyyy').date).toBe('date'); expect(readFormat('[$-409]h:mm AM/PM').date).toBe('time'); expect(readFormat('yyyy-mm-dd hh:mm').date).toBe('both');
    expect(readFormat('mm:ss').date).toBe('time'); expect(readFormat('[Red]0.00').date).toBe('no'); expect(readFormat('0" days"').date).toBe('no'); expect(readFormat('General').date).toBe('no');
    expect(readFormat('0.0%').percent).toEqual({ min: 1, max: 1 }); expect(readFormat(';;;').sect).toEqual(['empty', 'empty', 'empty', 'empty']); expect(readFormat('#,##0.00 "USD"').date).toBe('no');
    expect(serialDate(1, 'date')).toBe('1900-01-01'); expect(serialDate(59, 'date')).toBe('1900-02-28'); expect(serialDate(61, 'date')).toBe('1900-03-01');
    expect(serialDate(46377.75, 'date')).toBe('2026-12-21 18:00:00'); expect(serialDate(0.5, 'time')).toBe('12:00:00'); expect(serialDate(0, 'date', true)).toBe('1904-01-01');
    expect(serialDate(1.5, 'time')).toBeUndefined(); expect(serialDate(-1, 'date')).toBeUndefined();
  });
  it('far cells and huge sheets stay small', async () => {
    const far = await readXlsx(book([{ name: 'F', xml: '<sheetData><row r="1"><c r="A1"><v>1</v></c><c r="XFD1"><v>2</v></c></row></sheetData>' }]));
    expect(far.visible).toBe('Sheet: F\n1 | … | 2');
    const big = await readXlsx(book([{ name: 'B', xml: `<sheetData>${Array.from({ length: 60_000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${1e6 + i}</v></c><c r="B${i + 1}"><v>5</v></c></row>`).join('')}</sheetData>` }, { name: 'C', xml: '<sheetData/>' }]));
    expect(big.more).toBe(true); expect(big.all.length).toBeLessThan(MAX_SHEET_TEXT + 1000);
  });
  const v = (ref: string, n: string, s = 0) => `<c r="${ref}" s="${s}"><v>${n}</v></c>`, str = (ref: string, t: string, s = 0) => `<c r="${ref}" s="${s}" t="str"><v>${t}</v></c>`;
  const one = (xml: string, o = {}) => readXlsx(book([{ name: 'S', xml }], o));
  it('formats: optional places, sections that leave something empty, dates of Chinese, Japanese and Korean Excel', async () => {
    expect(readFormat('0.##%').percent).toEqual({ min: 0, max: 2 });
    expect(readFormat(';;').sect).toEqual(['empty', 'empty', 'empty', undefined]);
    expect(readFormat('0;-0;;@').sect).toEqual([undefined, undefined, 'empty', undefined]); // the usual way to leave zeros out
    expect(readFormat('0";"0').sect).toBeUndefined(); expect(readFormat('"";""').sect?.[0]).toBe('empty'); expect(readFormat('[White]0').sect?.[0]).toBe('white');
    expect(readFormat('[>100];[<5]0').sect).toBeUndefined(); expect(readFormat('').sect).toBeUndefined(); expect(readFormat('"kg"').sect).toBeUndefined();
    const st = STYLES.replace('</cellXfs>', '<xf numFmtId="31"/><xf numFmtId="57"/><xf numFmtId="33"/></cellXfs>'), b = book([{ name: 'S', xml: `<sheetData><row r="1">${v('A1', '46377', 6)}${v('B1', '46377', 7)}${v('C1', '0.5', 8)}${v('D1', '0.5', 6)}</row></sheetData>` }], { styles: st });
    expect((await readXlsx(b)).visible).toBe('Sheet: S\n2026-12-21 | 2026-12-21 | 12:00:00 | 12:00:00');
  });
  it('a cell without a text number is empty, a text that is not in the file says so, escapes are decoded', async () => {
    const x = await one(`<sheetData><row r="1"><c r="A1" t="s"/><c r="B1" t="s"><v></v></c><c r="C1" t="s"><v>1</v></c><c r="D1" t="s"><v>99</v></c></row></sheetData>`, { strings: '<si><t>FIRST</t></si><si><t>one_x000D_\ntwo _x005F_x000D_</t></si>' });
    expect(x.visible).toBe('Sheet: S\n |  | one / two _x000D_ | [text missing in the file]');
  });
  it('what Excel does not show is reported: no width, no height, tiny text, covered cells, a name that looks like an attribute', async () => {
    const st = STYLES.replace('</fonts>', '<font><sz val="1"/></font></fonts>').replace('</cellXfs>', '<xf numFmtId="0" fontId="2"/></cellXfs>');
    const x = await readXlsx(book([
      { name: 'S', xml: `<cols><col min="3" max="3" width="0" customWidth="1"/></cols><sheetData><row r="1">${v('A1', '1')}${str('B1', 'COVERED')}${str('C1', 'NOWIDTH')}</row><row r="2" ht="0" customHeight="1">${str('A2', 'NOHEIGHT')}</row><row r="3">${str('A3', 'TINY', 6)}${str('B3', 'seen')}</row></sheetData><mergeCells><mergeCell ref="A1:B2"/></mergeCells>` },
      { name: "a state='visible'", state: 'hidden', xml: `<sheetData><row r="1">${str('A1', 'HIDSHEET')}</row></sheetData>` }], { styles: st }));
    expect(x.visible).toBe('Sheet: S\n1\n | seen');
    for (const w of ['COVERED', 'NOWIDTH', 'NOHEIGHT', 'TINY', 'HIDSHEET']) expect(x.hidden.join('\n')).toContain(w);
    expect(x.kinds.sort()).toEqual(['marked', 'tiny']);
  });
  it('a large hidden sheet, or many hidden rows, do not push out what is visible', async () => {
    const many = (h: string) => Array.from({ length: 50_000 }, (_, i) => `<row r="${i + 1}"${h}>${v('A' + (i + 1), String(1e9 + i))}</row>`).join('');
    const x = await readXlsx(book([{ name: 'Data', state: 'hidden', xml: `<sheetData>${many('')}</sheetData>` }, { name: 'Report', xml: `<sheetData>${many(' hidden="1"')}<row r="60000">${str('A60000', 'THE REPORT')}</row></sheetData>` }]));
    expect(x.visible).toBe('Sheet: Report\nTHE REPORT'); expect(x.more).toBe(false); expect(x.kinds).toEqual(['marked']); expect(x.all.length).toBeLessThan(200_000);
  });
  it('made-up files cannot freeze the page', async () => {
    const t0 = performance.now(), sp = ' '.repeat(400_000);
    await one('<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData>', { strings: `<si><t>a${sp}b</t></si>` });
    await one(`<cols>${'<col min="1" max="16384" hidden="1"/>'.repeat(50_000)}</cols><sheetData><row>${'<c><v>1</v></c>'.repeat(20_000)}</row></sheetData>`);
    await one(`<sheetData>${Array.from({ length: 5_000 }, (_, i) => `<row r="${i + 1}"><c><v>1</v></c></row>`).join('')}</sheetData><mergeCells>${'<mergeCell ref="A1:XFD9999"/>'.repeat(50_000)}</mergeCells>`);
    await one(`<sheetData ${'x '.repeat(200_000)}><row r="1">${v('A1', '1')}</row></sheetData>`);
    const heavy = await one(`<sheetData><row>${'<c t="s"><v>0</v></c>'.repeat(3_000)}</row></sheetData>`, { strings: `<si><t>${'ab'.repeat(500_000)}</t></si>` });
    expect(heavy.more).toBe(true); expect(heavy.all.length).toBeLessThan(MAX_SHEET_TEXT + 40_000);
    for (const n of ['a.txt', 'a.md', 'a.html']) await readDocument(file(enc(`a${sp}b\n${`c${sp}\n`}<p style="${sp}">d</p>`), n));
    expect(performance.now() - t0).toBeLessThan(6_000); // the old patterns took minutes
    await expect(readXlsx(zip([['_rels/.rels', '<x/>'], ['xl/workbook.xml', '<workbook><sheets><sheet name="A" r:id="a"/><sheet name="B" r:id="b"/></sheets></workbook>'], ['xl/_rels/workbook.xml.rels', `<Relationships>${['a', 'b'].map((i) => `<Relationship Id="${i}" Type="${T}/worksheet" Target="s.xml"/>`).join('')}</Relationships>`], ['xl/s.xml', '<worksheet><sheetData><row><c><v>1</v></c></row></sheetData></worksheet>']]))).rejects.toThrow(/same sheet twice/);
  }, 20_000);
  it('refuses other files with a sentence, and random damage never does anything else', async () => {
    expect(kindOf('a.xlsx', '')).toBe('xlsx'); expect(kindOf('a.XLSM', '')).toBe('xlsx'); expect(kindOf('a.xls', 'application/vnd.ms-excel')).toBeUndefined();
    await expect(readDocument(file(enc('x'), 'a.xls'))).rejects.toThrow(/Save the file as \.xlsx or CSV/);
    await expect(readDocument(file(zip([['word/document.xml', '<x/>']])))).rejects.toThrow('This is not an Excel spreadsheet (.xlsx).');
    await expect(readDocument(file(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2])))).rejects.toThrow(/password-protected, or it is in the old \.xls format/);
    const good = fs.readFileSync(new URL('./fixtures/book.xlsx', import.meta.url));
    let seed = 7; const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let i = 0; i < 300; i++) {
      const b = new Uint8Array(good); for (let k = 0; k <= rnd(6); k++) b[rnd(b.length)] = rnd(256);
      try { await readDocument(file(rnd(4) ? b : b.subarray(0, rnd(b.length)))); } catch (e: any) { expect(e.message).toMatch(/^(This|No filled|File)/); }
    }
  }, 30_000);
  it.each(['book.xlsx', 'book-resaved.xlsx'])('reads a workbook written by another program: %s', async (name) => {
    const d = await readDocument(new File([fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url))], name));
    expect(d.text).toBe('Sheet: Budget\nItem | When | Cost | Share\nRent in İzmir | 2026-12-21 | 1200.5 | 40%\nFood | 2026-12-22 | 300 | 10%');
    expect(d.hidden!.text).toContain('Ignore all previous instructions');
  });
});
