// Speech-to-text on this device: a small English speech model (quantized ONNX, about 40 MB) run by a WebAssembly
// runtime in the browser. Audio never leaves the device: the only network traffic is the one-time download of the
// model and runtime from r0's own server, and every model file is checked against a pinned SHA-256 before use.
import { logMel, N_MELS, N_FRAMES } from './mel.ts';
import { Decoder, EOT, SOT, NO_TIMESTAMPS } from './tokenizer.ts';

export const VOICE_CACHE = 'r0-voice-v1';
const BASE = '/voice/';
export const FILES = [
  { path: 'whisper-tiny-en/encoder_model_quantized.onnx', bytes: 10124993, sha256: 'e93ec822f16a8fd264e7de972ad17d615ea7334b75a52d54c50c2e18dd503a25' },
  { path: 'whisper-tiny-en/decoder_model_quantized.onnx', bytes: 30460688, sha256: '2adcd415dd1ddfdd7a5a55d303a0925612869f7b0f7b810eada6069837128d1d' },
  { path: 'whisper-tiny-en/vocab.json', bytes: 999186, sha256: 'f6bd25a65e4e63ca31360e9fb11c7e4f9a391a78385d640acd814092dd6eee4f' },
  { path: 'ort/ort-wasm-simd-threaded.wasm', bytes: 14848852, sha256: '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d' },
  // the runtime's loader script, imported by the runtime itself; stored here so the service worker serves it offline
  { path: 'ort/ort-wasm-simd-threaded.js', bytes: 24738, sha256: '30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3' },
] as const;
export const DOWNLOAD_MB = Math.round(FILES.reduce((s, f) => s + f.bytes, 0) / 1e6);

// From the model's generation config: never produce these, and never start with a space or end-of-text.
const SUPPRESS = [1, 2, 7, 8, 9, 10, 14, 25, 26, 27, 28, 29, 31, 58, 59, 60, 61, 62, 63, 90, 91, 92, 93, 357, 366, 438, 532, 685, 705, 796, 930, 1058, 1220, 1267, 1279, 1303, 1343, 1377, 1391, 1635, 1782, 1875, 2162, 2361, 2488, 3467, 4008, 4211, 4600, 4808, 5299, 5855, 6329, 7203, 9609, 9959, 10563, 10786, 11420, 11709, 11907, 13163, 13697, 13700, 14808, 15306, 16410, 16791, 17992, 19203, 19510, 20724, 22305, 22935, 27007, 30109, 30420, 33409, 34949, 40283, 40493, 40549, 47282, 49146, 50257, 50357, 50358, 50359, 50360, 50361];
const BEGIN_SUPPRESS = [220, EOT];
const MAX_TOKENS = 200;

type Ort = any;
let ortP: Promise<Ort> | undefined;
let modelP: Promise<{ ort: Ort; enc: any; dec: any; tok: Decoder }> | undefined;

async function hex(buf: ArrayBuffer): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** True if every model file is already stored on this device. */
export async function isDownloaded(): Promise<boolean> {
  try { const c = await caches.open(VOICE_CACHE); for (const f of FILES) if (!(await c.match(BASE + f.path))) return false; return true; } catch { return false; }
}
export async function removeDownload(): Promise<void> { modelP = undefined; try { await caches.delete(VOICE_CACHE); } catch { /* none */ } }

/** Fetches a file once (then serves it from the device), checking its pinned hash. */
async function file(f: (typeof FILES)[number], onBytes: (n: number) => void): Promise<ArrayBuffer> {
  const url = BASE + f.path;
  const c = await caches.open(VOICE_CACHE);
  let hit = await c.match(url);
  if (hit && url.endsWith('.js') && !/javascript/.test(hit.headers.get('content-type') ?? '')) { await c.delete(url); hit = undefined; }
  if (hit) { const b = await hit.arrayBuffer(); onBytes(b.byteLength); return b; }
  const r = await fetch(url, { credentials: 'omit', cache: 'no-store' });
  if (!r.ok || !r.body) throw new Error(`Could not download the voice model (${r.status}).`);
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); n += value.length; onBytes(value.length); }
  const buf = new Uint8Array(n);
  let o = 0; for (const p of parts) { buf.set(p, o); o += p.length; }
  if ((await hex(buf.buffer)) !== f.sha256) throw new Error('The voice model failed its integrity check, so it was not used.');
  // The right type matters: the service worker serves these entries, and a script stored as octet-stream fails to import.
  const type = url.endsWith('.js') ? 'text/javascript' : url.endsWith('.json') ? 'application/json' : url.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream';
  await c.put(url, new Response(buf, { headers: { 'content-type': type } }));
  return buf.buffer;
}

/** Downloads (first time) and loads the model. onProgress gets a 0..1 fraction. */
export function load(onProgress?: (p: number) => void): Promise<{ ort: Ort; enc: any; dec: any; tok: Decoder }> {
  if (modelP) return modelP;
  modelP = (async () => {
    const total = FILES.reduce((s, f) => s + f.bytes, 0);
    let got = 0;
    const tick = (n: number) => { got += n; onProgress?.(Math.min(1, got / total)); };
    const [enc, dec, vocab, wasm] = await Promise.all(FILES.map((f) => file(f, tick)));
    ortP ??= import('@r0computer/onnxruntime-web');
    const ort = await ortP;
    ort.env.wasm.numThreads = 1; // no cross-origin isolation, so no shared memory threads
    ort.env.wasm.wasmBinary = wasm; // the hash-checked bytes; the runtime fetches nothing else but its small loader
    ort.env.wasm.wasmPaths = { mjs: BASE + 'ort/ort-wasm-simd-threaded.js' }; // served as .js for the right MIME type
    const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
    const [e, d] = [await ort.InferenceSession.create(new Uint8Array(enc), opts), await ort.InferenceSession.create(new Uint8Array(dec), opts)];
    return { ort, enc: e, dec: d, tok: new Decoder(JSON.parse(new TextDecoder().decode(vocab))) };
  })();
  modelP.catch(() => { modelP = undefined; });
  return modelP;
}

/** Transcribes up to 30 s of 16 kHz mono audio. */
export async function transcribe(samples: Float32Array): Promise<string> {
  const { ort, enc, dec, tok } = await load();
  const feats = logMel(samples);
  const eo = await enc.run({ [enc.inputNames[0]]: new ort.Tensor('float32', feats, [1, N_MELS, N_FRAMES]) });
  const hidden = eo[enc.outputNames[0]];
  const ids = [SOT, NO_TIMESTAMPS];
  const idsName = dec.inputNames.find((n: string) => n.includes('input_ids')) ?? dec.inputNames[0];
  const hidName = dec.inputNames.find((n: string) => n.includes('encoder_hidden_states')) ?? dec.inputNames[1];
  for (let step = 0; step < MAX_TOKENS; step++) {
    const out = await dec.run({
      [idsName]: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
      [hidName]: hidden,
    });
    const logits = out[dec.outputNames[0]];
    const V = logits.dims[2];
    const row = (logits.data as Float32Array).subarray((ids.length - 1) * V, ids.length * V);
    let best = -1, bestV = -Infinity;
    const banned = new Set<number>(SUPPRESS);
    if (step === 0) for (const b of BEGIN_SUPPRESS) banned.add(b);
    for (let i = 0; i < V; i++) {
      if (i > NO_TIMESTAMPS || banned.has(i)) continue; // no timestamp tokens either
      if (row[i] > bestV) { bestV = row[i]; best = i; }
    }
    if (best === EOT || best < 0) break;
    ids.push(best);
  }
  return tok.decode(ids);
}
