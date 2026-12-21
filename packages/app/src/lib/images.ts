// Image input for models that read images (P2). The image is decoded and re-drawn on this device (which drops EXIF,
// GPS and any other metadata in the file), scaled down, and kept only in the encrypted vault. It leaves the device
// only inside the end-to-end encrypted request body to the attested enclave, like an attached document.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '../../../attest/src/bytes.ts';

export interface ImageAttachment {
  name: string;
  /** Always JPEG: re-encoded on this device. */ type: 'image/jpeg';
  /** Base64 of the re-encoded JPEG. */ data: string;
  w: number; h: number;
  /** SHA-256 (hex) of the JPEG bytes: what receipts record instead of the image. */ sha256: string;
}

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif'];
export const MAX_IMAGE_INPUT_BYTES = 20_000_000;
/** Longest side after scaling. Vision models tile images at about this size; more only costs credits. */
export const MAX_IMAGE_SIDE = 1280;
export const JPEG_QUALITY = 0.82;
/** Upper bound for one encoded image (base64), well under the gateway's 1.5 MB message limit. */
export const MAX_IMAGE_B64 = 600_000;
/** Pictures one message can hold, and what they may take together: with NEAR's envelope about 730 KB of a request fit. */
export const MAX_IMAGES = 4;
export const IMAGES_BUDGET = 640_000;
export const imageCap = (n: number): number => Math.min(MAX_IMAGE_B64, Math.floor(IMAGES_BUDGET / Math.max(1, n)));
/** Tried in this order until a picture fits: less JPEG quality first, because text stays readable longer that way. */
const STEPS: [side: number, quality: number][] = [[MAX_IMAGE_SIDE, JPEG_QUALITY], [MAX_IMAGE_SIDE, 0.65], [1088, 0.65], [960, 0.6], [768, 0.6], [560, 0.6]];

/** iPhone photos. Safari can read them; other browsers cannot. Not in IMAGE_TYPES, so an iPhone's picker still hands over a JPEG. */
const isHeic = (f: { type: string; name: string }) => /^image\/hei[cf]$/i.test(f.type) || /\.(heic|heif)$/i.test(f.name);

export function isImageFile(f: { type: string; name: string }): boolean {
  return isHeic(f) || IMAGE_TYPES.includes(f.type.toLowerCase()) || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(f.name);
}

/** Target size keeping the aspect ratio, never upscaling. */
export function fitSize(w: number, h: number, max = MAX_IMAGE_SIDE): { w: number; h: number } {
  if (!(w > 0 && h > 0)) throw new Error('This image has no size.');
  const s = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

export function dataUrl(img: ImageAttachment): string { return `data:${img.type};base64,${img.data}`; }

/** How receipts and proofs record an image: by name, size and hash, never the pixels. */
export function imageRef(img: Pick<ImageAttachment, 'name' | 'w' | 'h' | 'sha256'>): string {
  return `[image ${img.name.replace(/[\[\]\n]/g, ' ').slice(0, 120)}, ${img.w}x${img.h}, sha256 ${img.sha256}]`;
}

/** What a model that cannot read images is told instead. */
export const IMAGE_NOT_SENT = '[The user attached an image here. It was not sent: this model does not read images.]';

/** What the model is told about an older picture that no longer fits into one message. */
export const IMAGE_LEFT_OUT = '[The user attached an image here earlier. It is left out now: the chat is too large to send it again.]';

/** What the model is told in place of n pictures: `reads` when it reads images but the chat is too large. */
export function imagesNote(n: number, reads: boolean): string {
  if (n === 1) return reads ? IMAGE_LEFT_OUT : IMAGE_NOT_SENT;
  return reads ? `[The user attached ${n} images here earlier. They are left out now: the chat is too large to send them again.]` : `[The user attached ${n} images here. They were not sent: this model does not read images.]`;
}

function b64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromJpeg(name: string, jpeg: Uint8Array, w: number, h: number): ImageAttachment {
  return { name: name.slice(0, 200) || 'image', type: 'image/jpeg', data: b64(jpeg), w, h, sha256: bytesToHex(sha256(jpeg)) };
}

/** Rough extra credits this image adds to a message (1 per started 64 KiB beyond the first, times the model's rate). */
export function imageCredits(imgs: Pick<ImageAttachment, 'data'>[], per64k = 1): number { return per64k * Math.ceil(imgs.reduce((n, i) => n + i.data.length, 0) / 65536); }

/** Decodes, scales and re-encodes the file on this device. Nothing is uploaded. */
export async function readImage(f: File, cap = MAX_IMAGE_B64): Promise<ImageAttachment> {
  if (f.size > MAX_IMAGE_INPUT_BYTES) throw new Error(`This image is too large (over ${MAX_IMAGE_INPUT_BYTES / 1e6} MB).`);
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(f); } catch { throw new Error(isHeic(f) ? 'This browser cannot read HEIC photos. Save the photo as JPEG and attach that, or open r0 in Safari.' : 'This image could not be read in this browser. Try a PNG or JPEG.'); }
  try { return await encodeImage(bmp, bmp.width, bmp.height, f.name, cap); } finally { bmp.close?.(); }
}

/** Draws a picture as a JPEG that takes at most `cap` (base64). */
export async function encodeImage(src: CanvasImageSource, width: number, height: number, name: string, cap = MAX_IMAGE_B64): Promise<ImageAttachment> {
  for (const [side, quality] of STEPS) {
    const { w, h } = fitSize(width, height, side);
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const g = cv.getContext('2d');
    if (!g) throw new Error('This browser cannot draw images.');
    g.fillStyle = 'white'; g.fillRect(0, 0, w, h); // transparent areas become white, not black, in JPEG
    g.drawImage(src, 0, 0, w, h);
    const blob: Blob | null = await new Promise((ok) => cv.toBlob(ok, 'image/jpeg', quality));
    if (!blob) throw new Error('This image could not be encoded.');
    const img = fromJpeg(name, new Uint8Array(await blob.arrayBuffer()), w, h);
    if (img.data.length <= cap) return img;
  }
  throw new Error('This image is still too large after scaling.');
}

/** The same picture, made smaller when it takes more than `cap`. */
export async function fitImage(img: ImageAttachment, cap: number): Promise<ImageAttachment> {
  if (img.data.length <= cap) return img;
  return readImage(new File([Uint8Array.from(atob(img.data), (c) => c.charCodeAt(0))], img.name, { type: img.type }), cap);
}

export function validImage(x: any): boolean {
  return !!x && typeof x === 'object' && typeof x.name === 'string' && x.name.length <= 200 && x.type === 'image/jpeg'
    && typeof x.data === 'string' && x.data.length <= MAX_IMAGE_B64 && /^[A-Za-z0-9+/]*={0,2}$/.test(x.data)
    && Number.isSafeInteger(x.w) && Number.isSafeInteger(x.h) && x.w > 0 && x.h > 0 && typeof x.sha256 === 'string' && /^[0-9a-f]{64}$/.test(x.sha256);
}
