// P2: image input for models that read images, and the grouped model picker.
import { describe, it, expect, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '../../attest/src/bytes.ts';
import { toWire, receiptView, withoutTag } from '../src/lib/send.ts';
import { fitSize, fromJpeg, imageRef, isImageFile, validImage, imageCredits, IMAGE_NOT_SENT, MAX_IMAGE_SIDE, dataUrl } from '../src/lib/images.ts';
import { cleanChat } from '../src/lib/chatSchema.ts';
import { withUserMessage, editDraft } from '../src/lib/turns.ts';
import { groupByFamily, familyOf, contextLabel } from '../src/lib/verify.ts';
import type { Chat } from '../src/lib/chats.ts';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 0xff, 0xd9]);
const img = fromJpeg('cat.png', jpeg, 640, 480);
const chat = (messages: any[]): Chat => ({ id: 'c1', title: 't', model: 'm', createdAt: '', updatedAt: '', ttl: null, messages } as any);

describe('image attachments', () => {
  it('scales down to the longest side, keeps the aspect ratio, never upscales', () => {
    expect(fitSize(4000, 3000)).toEqual({ w: MAX_IMAGE_SIDE, h: 960 });
    expect(fitSize(3000, 4000)).toEqual({ w: 960, h: MAX_IMAGE_SIDE });
    expect(fitSize(300, 200)).toEqual({ w: 300, h: 200 });
    expect(fitSize(10000, 1)).toEqual({ w: MAX_IMAGE_SIDE, h: 1 });
    expect(() => fitSize(0, 10)).toThrow();
  });
  it('records the SHA-256 of the exact JPEG bytes and base64 that decodes back to them', () => {
    expect(img.sha256).toBe(bytesToHex(sha256(jpeg)));
    expect(Uint8Array.from(atob(img.data), (c) => c.charCodeAt(0))).toEqual(jpeg);
    expect(dataUrl(img)).toBe(`data:image/jpeg;base64,${img.data}`);
  });
  it('knows image files by type or extension', () => {
    expect(isImageFile({ type: 'image/png', name: 'x' })).toBe(true);
    expect(isImageFile({ type: '', name: 'a.JPG' })).toBe(true);
    expect(isImageFile({ type: '', name: 'IMG_1.HEIC' })).toBe(true); // Safari reads it; elsewhere the message says what to do
    expect(isImageFile({ type: 'application/pdf', name: 'a.pdf' })).toBe(false);
    expect(isImageFile({ type: 'image/svg+xml', name: 'a.svg' })).toBe(false); // SVG is a document with scripts, not a picture
  });
  it('the reference in receipts carries name, size and hash, never pixels; brackets in names cannot fake one', () => {
    expect(imageRef(img)).toBe(`[image cat.png, 640x480, sha256 ${img.sha256}]`);
    expect(imageRef({ ...img, name: 'a]b[c\nd' })).toContain('a b c d');
  });
  it('estimates the credits an image adds', () => {
    expect(imageCredits([{ ...img, data: 'A'.repeat(65536) }], 5)).toBe(5);
    expect(imageCredits([{ ...img, data: 'A'.repeat(65537) }], 2)).toBe(4);
    expect(imageCredits([{ ...img, data: 'A'.repeat(30000) }, { ...img, data: 'A'.repeat(30000) }], 2)).toBe(2); // counted together
  });
  it('stored chats keep a valid image and drop a forged one', () => {
    const now = Date.now(), at = new Date(now - 1000).toISOString();
    const base = { id: 'c', title: 't', model: 'm', createdAt: at, updatedAt: at, ttl: null };
    const ok = cleanChat({ ...base, messages: [{ role: 'user', content: 'q', at, image: img }] } as any, now);
    expect(ok?.messages[0].image).toEqual(img);
    for (const bad of [{ ...img, type: 'image/svg+xml' }, { ...img, data: '<script>' }, { ...img, sha256: 'x' }, { ...img, w: -1 }, { ...img, data: 'A'.repeat(700_000) }]) {
      const c = cleanChat({ ...base, messages: [{ role: 'user', content: 'q', at, image: bad }] } as any, now);
      expect(c?.messages[0].image).toBeUndefined();
    }
    expect(validImage(img)).toBe(true);
  });
});

describe('images on the wire (inside the encrypted body only)', () => {
  const c = chat([{ role: 'user', content: 'what is this', image: img }, { role: 'assistant', content: 'a cat' }, { role: 'user', content: 'sure?' }]);
  it('a model that reads images gets text + image parts', () => {
    const w = toWire(c, undefined, true);
    expect(w[0]).toEqual({ role: 'user', content: [{ type: 'text', text: 'what is this' }, { type: 'image_url', image_url: { url: dataUrl(img) } }] });
    expect(w.slice(1)).toEqual([{ role: 'assistant', content: 'a cat' }, { role: 'user', content: 'sure?' }]);
  });
  it('an image-only message sends just the image', () => {
    expect(toWire(chat([{ role: 'user', content: '', image: img }]), undefined, true)[0].content).toEqual([{ type: 'image_url', image_url: { url: dataUrl(img) } }]);
  });
  it('a model that does not read images never gets the pixels and is told one was left out', () => {
    const w = toWire(c, undefined, false);
    expect(JSON.stringify(w)).not.toContain(img.data);
    expect(w[0]).toEqual({ role: 'user', content: `what is this\n\n${IMAGE_NOT_SENT}` });
  });
  it('the cache tag still leads and is removed for receipts', () => {
    const w = toWire(c, 'a'.repeat(24), true);
    expect(w[0].role).toBe('system');
    expect(withoutTag(w)[0].role).toBe('user');
  });
  it('receipts record the image by its reference, as text', () => {
    const r = receiptView(withoutTag(toWire(c, 'a'.repeat(24), true)), c);
    expect(r[0]).toEqual({ role: 'user', content: `what is this\n\n${imageRef(img)}` });
    expect(JSON.stringify(r)).not.toContain(img.data);
    expect(r.every((m) => typeof m.content === 'string')).toBe(true);
  });
  it('send and edit carry the image', () => {
    const c2 = withUserMessage(chat([]), 'hi', undefined, undefined, [img]);
    expect(c2.messages[0].image).toBe(img);
    expect(editDraft(c2)?.images).toEqual([img]);
    expect(withUserMessage(chat([]), 'hi').messages[0].image).toBeUndefined();
  });
});

describe('model picker groups', () => {
  it('groups by family in order of first appearance, catalog order inside', () => {
    const g = groupByFamily([{ id: 'deepseek-ai/A', family: 'DeepSeek' }, { id: 'Qwen/B', family: 'Qwen' }, { id: 'Qwen/C', family: 'Qwen' }, { id: 'z-ai/D' }]);
    expect(g.map((x) => [x.family, x.models.map((m) => m.id)])).toEqual([['DeepSeek', ['deepseek-ai/A']], ['Qwen', ['Qwen/B', 'Qwen/C']], ['GLM', ['z-ai/D']]]);
  });
  it('family from the publisher when none is given', () => {
    expect(familyOf('moonshotai/kimi-k3')).toBe('Kimi');
    expect(familyOf('Qwen/Qwen3')).toBe('Qwen');
    expect(familyOf('plain')).toBe('Other');
  });
  it('context sizes read like people say them', () => {
    expect(contextLabel(16384)).toBe('16k');
    expect(contextLabel(262144)).toBe('256k');
    expect(contextLabel(1048576)).toBe('1M');
    expect(contextLabel(0)).toBe('?');
  });
});
