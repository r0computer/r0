// P6g: image generation. The prompt is encrypted on this device (NEAR E2EE v4) to the key of the model enclave whose
// attestation this device has just checked, and travels inside r0's OHTTP relay. The image comes back sealed to a key
// only this device holds and is opened here. r0 sees the sizes and timing, never the prompt or the picture.
import { encryptRequest, KIND_RESPONSE } from '../../../attest/src/e2ee.ts';
import { ohttpFetch, collect } from '../../../attest/src/client.ts';
import { enc, dec } from '../../../attest/src/bytes.ts';
import { ohttp, type Config } from './api.ts';
import * as credits from './credits.ts';
import { verifyModel, pickable, type Verified } from './verify.ts';
import { strictMode, strictRefusal } from './strict.ts';

export interface ImageModel { id: string; name: string; provider: string; credits: number; task: 'image'; e2ee: 'near-v4'; sizes: string[] }

/** The longest prompt sent (the model reads only the start of a longer one anyway). */
export const MAX_PROMPT = 2000;

/** The image model to use: the first one offered. */
export function imageModel(c: Config): ImageModel | undefined { return c.imageModels?.find((m) => m.task === 'image'); }

const PNG_MAGIC = [137, 80, 78, 71, 13, 10, 26, 10];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const WEBP = (b: Uint8Array) => b.length > 12 && dec.decode(b.subarray(0, 4)) === 'RIFF' && dec.decode(b.subarray(8, 12)) === 'WEBP';

/** The image type from its first bytes; anything else is refused (never rendered as HTML or SVG). */
export function imageType(b: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | undefined {
  if (PNG_MAGIC.every((x, i) => b[i] === x)) return 'image/png';
  if (JPEG_MAGIC.every((x, i) => b[i] === x)) return 'image/jpeg';
  if (WEBP(b)) return 'image/webp';
  return undefined;
}

function b64decode(s: string): Uint8Array {
  const bin = atob(s.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Opens the sealed reply: an outer JSON object with only metadata and `encrypted_response`. */
export function openImageReply(sess: { open(hex: string, kind: number, seq: number, final: boolean): string }, raw: Uint8Array): { bytes: Uint8Array; type: string; id?: string } {
  let outer: any;
  try { outer = JSON.parse(dec.decode(raw)); } catch { throw new Error('The image reply could not be read.'); }
  const allowed = new Set(['id', 'object', 'created', 'model', 'encrypted_response', 'usage', 'service_tier']);
  if (!outer || typeof outer !== 'object' || Object.keys(outer).some((k) => !allowed.has(k))) throw new Error('The image reply was not encrypted: refused.');
  if (typeof outer.encrypted_response !== 'string' || !/^[0-9a-f]+$/i.test(outer.encrypted_response)) throw new Error('The image reply was not encrypted: refused.');
  const inner = JSON.parse(sess.open(outer.encrypted_response, KIND_RESPONSE, 0, true));
  if (outer.id != null && inner.id !== outer.id) throw new Error('The image reply did not match its id: refused.');
  const b64 = inner?.data?.[0]?.b64_json;
  if (typeof b64 !== 'string' || !b64) throw new Error('The reply held no image.');
  const bytes = b64decode(b64);
  const type = imageType(bytes);
  if (!type) throw new Error('The reply was not a PNG, JPEG or WebP image: refused.');
  return { bytes, type, id: typeof inner.id === 'string' ? inner.id : undefined };
}

/** Checks the enclave, pays, sends the sealed prompt and returns the image. Refuses before sending when a check does
 *  not pass (or, in strict mode, when it only partly passes). */
export async function generateImage(c: Config, m: ImageModel, prompt: string, o: { size?: string; seed?: number; incognito?: boolean; check?: (c: Config, id: string, force: boolean) => Promise<Verified> } = {}): Promise<{ bytes: Uint8Array; type: string; v: Verified; prompt: string; size: string }> {
  const text = prompt.trim().slice(0, MAX_PROMPT);
  if (!text) throw new Error('Describe the image first.');
  const size = o.size && m.sizes.includes(o.size) ? o.size : m.sizes[0];
  const v = await (o.check ?? verifyModel)(c, m.id, strictMode());
  if (!pickable(v) || !v.identity?.e2eeKey) throw new Error(`The image model's enclave did not pass its check, so nothing was sent. ${v.summary ?? ''}`.trim());
  if (strictMode()) { const why = strictRefusal(v as any); if (why) throw new Error(why); }
  const path = '/v1/images/generations';
  const sess = encryptRequest(v.identity.e2eeKey, path, { model: m.id, prompt: text, n: 1, size, response_format: 'b64_json', ...(Number.isSafeInteger(o.seed) ? { seed: o.seed } : {}) });
  const purse = await credits.purseFor(c, m.credits); // MAIN2-c: one pocket per request, free and test credits first
  const tokens = await purse.take(c, m.credits, m.id, !!o.incognito);
  if (tokens.length !== m.credits) throw new Error('You are out of credits. Get free daily credits or buy more in Credits.');
  try {
    const headers: [string, string][] = [['x-r0-model', m.id], ['x-r0-credits', tokens.join(',')], ...Object.entries(sess.headers)];
    const res = await ohttpFetch(ohttp(c), 'POST', '/v1/image', headers, enc.encode(JSON.stringify(sess.body)));
    const raw = await collect(res.body);
    if (res.status !== 200) {
      let j: any; try { j = JSON.parse(dec.decode(raw)); } catch { j = undefined; }
      const why = typeof j?.error === 'string' ? j.error : j?.error?.message ?? `error ${res.status}`;
      throw Object.assign(new Error(`Image generation failed: ${String(why).slice(0, 200)}`), { status: res.status });
    }
    const out = openImageReply(sess, raw);
    return { bytes: out.bytes, type: out.type, v, prompt: text, size };
  } catch (e) {
    await purse.afterFailure(c, tokens, e, m.id, !!o.incognito).catch(() => {}); // like chat (U-refund)
    throw e;
  }
}
