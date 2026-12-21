import { describe, it, expect } from 'vitest';
import { withUserMessage, editDraft } from '../src/lib/turns.ts';
import { toWire, receiptView } from '../src/lib/send.ts';
import { cleanChat } from '../src/lib/chatSchema.ts';
import { imagesLeftOut } from '../src/lib/limits.ts';
import { fromJpeg, dataUrl, imageRef, imageCap, MAX_IMAGES, IMAGES_BUDGET, MAX_IMAGE_B64 } from '../src/lib/images.ts';
import { imagesOf } from '../src/lib/msgDocs.ts';
import { newChat } from '../src/lib/chats.ts';

const pic = (n: number, size = 30) => fromJpeg(`p${n}.jpg`, new Uint8Array(size).fill(n), 10, 10);
const P = [1, 2, 3].map((n) => pic(n));
const chat = () => withUserMessage(newChat('m'), 'read these pages', [{ name: 'a.txt', text: 'alpha' }], undefined, P);

describe('U-manyimages: several pictures in one message', () => {
  it('sends all of them in order after the text', () => {
    const c = toWire(chat(), undefined, true)[0].content as any[];
    expect(c.map((p) => p.type)).toEqual(['text', 'image_url', 'image_url', 'image_url']);
    expect(c.slice(1).map((p) => p.image_url.url)).toEqual(P.map(dataUrl));
    expect(c[0].text).toMatch(/alpha[\s\S]*read these pages$/);
  });
  it('a model that does not read images is told how many it did not get', () => {
    const t = toWire(chat(), undefined, false)[0].content as string;
    expect(t).toContain('attached 3 images here. They were not sent');
    expect(t).not.toContain('base64');
  });
  it('the receipt names each one by its hash', () => {
    const t = receiptView(toWire(chat(), undefined, true), chat())[0].content;
    for (const p of P) expect(t).toContain(imageRef(p));
  });
  it('survive an edit, a backup and a sync; damaged ones are dropped', () => {
    expect(editDraft(chat())!.images).toEqual(P);
    const c = JSON.parse(JSON.stringify(chat()));
    expect(imagesOf(cleanChat(c)!.messages[0])).toEqual(P);
    c.messages[0].images[1].data = '<svg>';
    expect(imagesOf(cleanChat(c)!.messages[0])).toEqual([P[0]]);
  });
  it('fit together into the smallest request limit, and older messages give way first', () => {
    expect(imageCap(1)).toBe(MAX_IMAGE_B64);
    for (let n = 1; n <= MAX_IMAGES; n++) expect(n * imageCap(n)).toBeLessThanOrEqual(IMAGES_BUDGET);
    const m = [1, 2].map((k) => withUserMessage(newChat('m'), 'q' + k, [], undefined, [pic(k, 150_000), pic(k + 2, 150_000)]).messages[0]);
    expect([...imagesLeftOut(m, 730_000)]).toEqual([m[0]]);
  });
});
