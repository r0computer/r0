import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { melFilters, logMel, N_MELS, N_FRAMES, SAMPLE_RATE } from '../src/lib/voice/mel.ts';
import { Decoder } from '../src/lib/voice/tokenizer.ts';

/** Minimal .npz reader (zip of .npy files) for the reference filterbank. */
function npz(path: string): Record<string, { shape: number[]; data: Float32Array }> {
  const buf = fs.readFileSync(path);
  const out: Record<string, { shape: number[]; data: Float32Array }> = {};
  let p = 0;
  while (buf.readUInt32LE(p) === 0x04034b50) {
    const method = buf.readUInt16LE(p + 8), csize = buf.readUInt32LE(p + 18), nlen = buf.readUInt16LE(p + 26), xlen = buf.readUInt16LE(p + 28);
    const name = buf.subarray(p + 30, p + 30 + nlen).toString();
    const raw = buf.subarray(p + 30 + nlen + xlen, p + 30 + nlen + xlen + csize);
    const npy = method === 8 ? zlib.inflateRawSync(raw) : raw;
    const hlen = npy.readUInt16LE(8);
    const header = npy.subarray(10, 10 + hlen).toString();
    const shape = header.match(/'shape': \(([^)]*)\)/)![1].split(',').filter((s) => s.trim()).map(Number);
    expect(header).toContain("'descr': '<f4'");
    const body = npy.subarray(10 + hlen);
    out[name.replace('.npy', '')] = { shape, data: new Float32Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)) };
    p += 30 + nlen + xlen + csize;
  }
  return out;
}

describe('voice: mel front end', () => {
  it('filterbank matches the reference within float precision', () => {
    const ref = npz(new URL('../../../tests/fixtures/voice/mel_filters.npz', import.meta.url).pathname).mel_80;
    expect(ref.shape).toEqual([80, 201]);
    const mine = melFilters();
    let maxErr = 0;
    for (let i = 0; i < mine.length; i++) maxErr = Math.max(maxErr, Math.abs(mine[i] - ref.data[i]));
    expect(maxErr).toBeLessThan(1e-6);
  });
  it('produces 80 x 3000 features with the documented range', () => {
    const t = new Float32Array(SAMPLE_RATE * 2);
    for (let i = 0; i < t.length; i++) t[i] = 0.3 * Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE);
    const t0 = performance.now();
    const f = logMel(t);
    const ms = performance.now() - t0;
    expect(f.length).toBe(N_MELS * N_FRAMES);
    let max = -Infinity, min = Infinity;
    for (const v of f) { max = Math.max(max, v); min = Math.min(min, v); }
    expect(max - min).toBeCloseTo(2, 5); // floor at max - 8 in log10 units, then / 4
    // the 440 Hz tone lands in a low mel band, not a high one
    const band = (m: number) => f[m * N_FRAMES + 50];
    expect(band(10)).toBeGreaterThan(band(70));
    // silence after the tone is at the floor
    expect(f[10 * N_FRAMES + 2900]).toBeCloseTo(min, 5);
    expect(ms).toBeLessThan(3000);
  });
});

describe('voice: token decoding', () => {
  // byte-level BPE: "Ġ" is a space, "Ã©" is the UTF-8 bytes of "é"
  const vocab = { 'And': 0, 'Ġso': 1, 'Ġmy': 2, 'Ġfellow': 3, ',': 4, 'Ġcaf': 5, 'Ã©': 6, '<|endoftext|>': 50256 };
  const d = new Decoder(vocab);
  it('joins tokens, restores spaces and multi-byte characters, drops special tokens', () => {
    expect(d.decode([50257, 50362, 0, 1, 2, 3, 4, 5, 6, 50256])).toBe('And so my fellow, café');
  });
  it('ignores unknown ids', () => { expect(d.decode([0, 40000, 1])).toBe('And so'); });
});

describe('voice: download size shown to the user', () => {
  it('matches the pinned files', async () => {
    const { DOWNLOAD_MB, FILES } = await import('../src/lib/voice/whisper.ts');
    const { VOICE_MB } = await import('../src/ui/Voice.tsx');
    expect(VOICE_MB).toBe(DOWNLOAD_MB);
    expect(FILES.every((f) => /^[0-9a-f]{64}$/.test(f.sha256))).toBe(true);
  });
});
