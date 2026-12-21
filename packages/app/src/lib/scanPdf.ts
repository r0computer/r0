// U-scanpdf: a PDF whose pages are pictures of text (a scan). The first pages are drawn on this device and attached as
// pictures, for models that read images; like every picture they leave the device only inside the sealed message.
import { encodeImage, type ImageAttachment, MAX_IMAGE_SIDE } from './images.ts';

/** The decoders for fax and JPEG 2000 pictures, which many scanners write. Loaded only when a page needs one; the browser
 *  refuses a file that is not the one named here (test/scanPdf.test.ts compares them with the installed package). */
export const DECODERS: Record<string, string> = {
  'jbig2.wasm': 'sha384-iaCfit7ahDwR6i0sUBtQtjqoUs/cixFPu1hRkl4j14vBZ9WWoGkJhy0wQ9N9P5ED',
  'openjpeg.wasm': 'sha384-zUaz4HmvfKEHP9lus9TOMat1FFL0UcpbPw5V11mhoW2ma/L1IDw03o1QQqv7AkF2',
};

/** Hands the PDF reader its decoders from r0's own files. */
export function decoderFactory(failed: (file: string) => void) {
  return class {
    async fetch({ filename }: { kind: string; filename: string }): Promise<Uint8Array> {
      try {
        const url: string | undefined = filename === 'jbig2.wasm' ? (await import('pdfjs-dist/wasm/jbig2.wasm?url')).default : filename === 'openjpeg.wasm' ? (await import('pdfjs-dist/wasm/openjpeg.wasm?url')).default : undefined;
        if (!url) throw new Error('not used here'); // fonts and character maps: a scan has none
        const r = await fetch(url, { integrity: DECODERS[filename], credentials: 'omit' });
        if (!r.ok) throw new Error(String(r.status));
        return new Uint8Array(await r.arrayBuffer());
      } catch (e) { if (DECODERS[filename]) failed(filename); throw e; }
    }
  };
}

/** Whether a drawn page shows anything: a page that could not be decoded stays white. */
export function hasInk(px: Uint8ClampedArray): boolean {
  let n = 0;
  for (let i = 0; i < px.length; i += 4) if (px[i] < 200 || px[i + 1] < 200 || px[i + 2] < 200) { if (++n > 20) return true; }
  return false;
}

/** The first pages that show something, as pictures of at most `capFor(how many)` (base64) each. */
export async function scanPages(f: File, max: number, capFor: (n: number) => number, stopped: () => boolean = () => false): Promise<{ pictures: ImageAttachment[]; pages: number[]; of: number; cap: number }> {
  const { openPdf } = await import('./docs.ts');
  let missing = false;
  const { doc, close } = await openPdf(new Uint8Array(await f.arrayBuffer()), { BinaryDataFactory: decoderFactory(() => { missing = true; }) });
  try {
    const pictures: ImageAttachment[] = [], pages: number[] = [], cap = capFor(Math.min(max, doc.numPages));
    // blank pages are passed over, but not without end in a long file
    for (let i = 1; i <= Math.min(doc.numPages, max + 10) && pictures.length < max && !stopped(); i++) {
      const page = await doc.getPage(i);
      const v = page.getViewport({ scale: 1 });
      const view = page.getViewport({ scale: MAX_IMAGE_SIDE / Math.max(v.width, v.height) });
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(view.width)); cv.height = Math.max(1, Math.round(view.height));
      const g = cv.getContext('2d', { willReadFrequently: true });
      if (!g) throw new Error('This browser cannot draw images.');
      await page.render({ canvas: cv, canvasContext: g, viewport: view, background: 'white' }).promise;
      page.cleanup?.();
      if (hasInk(g.getImageData(0, 0, cv.width, cv.height).data)) { pictures.push(await encodeImage(cv, cv.width, cv.height, `${f.name.slice(0, 160)}, page ${i}`, cap)); pages.push(i); }
      cv.width = cv.height = 0; // Safari keeps the memory of a canvas until it is emptied
    }
    if (!pictures.length && !stopped()) throw new Error(missing ? 'The part of r0 that reads this kind of scan could not be loaded. Check your connection and attach the file again.' : 'No text and no readable pages found in this PDF.');
    return { pictures, pages, of: doc.numPages, cap };
  } finally { await close(); }
}

/** "page 1", "pages 1 to 4", "pages 1, 3 and 4" */
export function pageNames(p: number[]): string {
  if (p.length === 1) return `page ${p[0]}`;
  if (p.length > 2 && p[p.length - 1] - p[0] === p.length - 1) return `pages ${p[0]} to ${p[p.length - 1]}`;
  return `pages ${p.slice(0, -1).join(', ')} and ${p[p.length - 1]}`;
}
