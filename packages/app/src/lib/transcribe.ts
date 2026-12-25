// P6f: speech to text. The audio file and the request travel as one multipart form, sealed (EHBP, hybrid
// post-quantum key) to the router enclave whose attestation this device has just checked, inside r0's OHTTP relay.
// r0 sees the size and a random multipart boundary, nothing else. The transcript comes back sealed and is opened here.
import { sealRequest } from '../../../attest/src/ehbp.ts';
import { KEM_XWING, KEM_DHKEM_X25519 } from '../../../attest/src/hpke.ts';
import { ohttpFetch, collect } from '../../../attest/src/client.ts';
import { enc, dec, hexToBytes, bytesToHex, randomBytes } from '../../../attest/src/bytes.ts';
import { ohttp, type Config } from './api.ts';
import * as credits from './credits.ts';
import { verifyModel, pickable, type Verified } from './verify.ts';
import { strictMode, strictRefusal } from './strict.ts';

export interface AudioModel { id: string; name: string; provider: string; credits: number; task: 'transcribe' | 'speak'; maxBytes: number; e2ee: 'ehbp'; /** speak */ voices?: string[]; maxChars?: number }

/** Audio types the providers take. The file is sent as it is (not re-encoded). */
export const AUDIO_EXT = /\.(mp3|m4a|mp4|wav|ogg|oga|opus|webm|flac|aac)$/i;
export function isAudioFile(f: { name: string; type: string }): boolean { return f.type.startsWith('audio/') || AUDIO_EXT.test(f.name); }

/** The transcription model to use: the first one offered. */
export function audioModel(c: Config): AudioModel | undefined { return c.audioModels?.find((m) => m.task === 'transcribe'); }

/** A file name that cannot break the multipart header (kept short; only shown back in the demo). */
export function safeName(name: string): string {
  const ext = (AUDIO_EXT.exec(name)?.[0] ?? '.audio').toLowerCase();
  const base = name.replace(AUDIO_EXT, '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 40) || 'audio';
  return base + ext;
}

/** multipart/form-data with fields model, response_format=json and the file. */
export function multipart(fields: Record<string, string>, file: { name: string; type: string; bytes: Uint8Array }, boundary = 'r0' + bytesToHex(randomBytes(16))): { body: Uint8Array; contentType: string } {
  const parts: Uint8Array[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  const type = /^audio\/[a-z0-9.+-]+$/i.test(file.type) ? file.type : 'application/octet-stream';
  parts.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName(file.name)}"\r\nContent-Type: ${type}\r\n\r\n`), file.bytes, enc.encode(`\r\n--${boundary}--\r\n`));
  const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0; for (const p of parts) { body.set(p, i); i += p.length; }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

export function sizeText(bytes: number): string { return bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`; }

/** Checks the enclave, pays, sends the sealed audio and returns the transcript. Refuses before sending when a check
 *  does not pass (or, in strict mode, when it only partly passes). */
export async function transcribe(c: Config, m: AudioModel, file: { name: string; type: string; bytes: Uint8Array }, o: { incognito?: boolean; check?: (c: Config, id: string, force: boolean) => Promise<Verified> } = {}): Promise<{ text: string; v: Verified }> {
  if (file.bytes.length > m.maxBytes) throw new Error(`This audio file is ${sizeText(file.bytes.length)}; the limit is ${sizeText(m.maxBytes)} (about 6 minutes of a voice recording). Shorten it, or record a shorter clip.`);
  if (!file.bytes.length) throw new Error('This audio file is empty.');
  const v = await (o.check ?? verifyModel)(c, m.id, strictMode());
  if (!pickable(v) || !v.identity?.e2eeKey) throw new Error(`The speech-to-text enclave did not pass its check, so nothing was sent. ${v.summary ?? ''}`.trim());
  if (strictMode()) { const why = strictRefusal(v as any); if (why) throw new Error(why); }
  const form = multipart({ model: m.id.slice(m.id.indexOf('/') + 1), response_format: 'json' }, file);
  const s = sealRequest(v.identity.e2eeKem === 'x25519' ? KEM_DHKEM_X25519 : KEM_XWING, hexToBytes(v.identity.e2eeKey), form.body);
  const purse = await credits.purseFor(c, m.credits); // MAIN2-c: one pocket per request, free and test credits first
  const tokens = await purse.take(c, m.credits, m.id, !!o.incognito);
  if (tokens.length !== m.credits) throw new Error('You are out of credits. Get free daily credits or buy more in Credits.');
  try {
    const headers: [string, string][] = [['x-r0-model', m.id], ['x-r0-credits', tokens.join(',')], ['ehbp-encapsulated-key', s.encHex], ['x-r0-enclave-host', v.identity.host ?? ''], ['x-r0-content-type', form.contentType]];
    const res = await ohttpFetch(ohttp(c), 'POST', '/v1/audio', headers, s.body);
    const raw = await collect(res.body);
    const nonce = res.headers.find(([k]) => k.toLowerCase() === 'ehbp-response-nonce')?.[1];
    let text = '';
    if (nonce) { const pts = s.responseOpener(nonce).push(raw, true); text = dec.decode(concat(pts)); } else text = dec.decode(raw);
    let j: any; try { j = JSON.parse(text); } catch { j = undefined; }
    if (res.status !== 200 || !nonce) {
      const why = typeof j?.error === 'string' ? j.error : j?.error?.message ?? `error ${res.status}`;
      throw Object.assign(new Error(`Transcription failed: ${String(why).slice(0, 200)}`), { status: res.status });
    }
    if (typeof j?.text !== 'string') throw new Error('The transcript could not be read.');
    return { text: j.text.trim(), v };
  } catch (e) {
    await purse.afterFailure(c, tokens, e, m.id, !!o.incognito).catch(() => {}); // like chat (U-refund)
    throw e;
  }
}

function concat(a: Uint8Array[]): Uint8Array { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; }
