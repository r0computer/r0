import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { DECODERS, hasInk, pageNames } from '../src/lib/scanPdf.ts';
import { docSummary } from '../src/lib/docs.ts';

describe('U-scanpdf', () => {
  it('pins the decoders of the installed PDF reader', () => {
    const dir = createRequire(import.meta.url).resolve('pdfjs-dist/package.json').replace('package.json', 'wasm/');
    for (const [f, h] of Object.entries(DECODERS)) expect(h, `${f} changed: check the new version, then update DECODERS`).toBe('sha384-' + createHash('sha384').update(readFileSync(dir + f)).digest('base64'));
  });
  it('names pages', () => {
    expect(pageNames([2])).toBe('page 2');
    expect(pageNames([1, 2])).toBe('pages 1 and 2');
    expect(pageNames([1, 2, 3, 4])).toBe('pages 1 to 4');
    expect(pageNames([1, 3, 4])).toBe('pages 1, 3 and 4');
  });
  it('tells a white page from a drawn one', () => {
    const px = new Uint8ClampedArray(400 * 4).fill(255);
    expect(hasInk(px)).toBe(false);
    px.fill(0, 0, 4 * 10);
    expect(hasInk(px)).toBe(false); // dust
    px.fill(0, 0, 4 * 40);
    expect(hasInk(px)).toBe(true);
  });
  it('says which pages of a PDF gave no text', () => {
    expect(docSummary({ pages: 3, text: 'abc', noText: [3] })).toBe('3 pages · 3 characters · no text on page 3');
    expect(docSummary({ pages: 9, text: 'abc', noText: [1, 2, 3, 4, 5, 6, 7] })).toContain('no text on pages 1, 2, 3, 4, 5 and 2 more');
  });
});
