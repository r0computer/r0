// W-wallet-qr: the encoder's output is read back by a reader written separately from the spec (own GF(256), own
// function-pattern map, own zigzag walk, own format/BCH check), and the Reed-Solomon part is checked against a
// published worked example. A code that this reader accepts has correct finders, timing, format, layout, masking,
// interleaving and error correction.
import { describe, expect, it } from 'vitest';
import { encodeQr, rsEncode, formatBits, versionBits, qrPath, QR_MAX_BYTES, type QrCode } from '../src/lib/qr.ts';

// ---- independent reader ----
const GEXP: number[] = [], GLOG: number[] = new Array(256).fill(0);
for (let i = 0, x = 1; i < 510; i++) { GEXP[i] = x; if (i < 255) GLOG[x] = i; x = x * 2; if (x > 255) x ^= 285; }
const mul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : GEXP[(GLOG[a] + GLOG[b]) % 255]);

// Level M block table from the standard: [ec per block, [count, data per block]...]
const TABLE: Record<number, [number, Array<[number, number]>]> = {
  1: [10, [[1, 16]]], 2: [16, [[1, 28]]], 3: [26, [[1, 44]]], 4: [18, [[2, 32]]], 5: [24, [[2, 43]]],
  6: [16, [[4, 27]]], 7: [18, [[4, 31]]], 8: [22, [[2, 38], [2, 39]]], 9: [22, [[3, 36], [2, 37]]], 10: [26, [[4, 43], [1, 44]]],
};
const CENTERS: Record<number, number[]> = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };

function polyMod(v: number, gen: number, genDeg: number): number {
  for (let bit = 30; bit >= genDeg; bit--) if (v & (1 << bit)) v ^= gen << (bit - genDeg);
  return v;
}

function read(q: QrCode): string {
  const n = q.size, ver = (n - 17) / 4;
  expect(Number.isInteger(ver)).toBe(true);
  const dark = (r: number, c: number) => q.modules[r * n + c] === 1;

  // Finders: 7x7, dark ring, light ring, dark 3x3 core; separators light.
  for (const [r0, c0] of [[0, 0], [0, n - 7], [n - 7, 0]]) for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) {
    const edge = r === 0 || r === 6 || c === 0 || c === 6, core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
    expect(dark(r0 + r, c0 + c)).toBe(edge || core);
  }
  for (let i = 0; i < 8; i++) { expect(dark(7, i)).toBe(false); expect(dark(i, n - 8)).toBe(false); expect(dark(n - 8, i)).toBe(false); }
  for (let i = 8; i < n - 8; i++) { expect(dark(6, i)).toBe(i % 2 === 0); expect(dark(i, 6)).toBe(i % 2 === 0); }
  expect(dark(4 * ver + 9, 8)).toBe(true);

  // Format, copy 1 read MSB first: row 8 cols 0-5, 7, 8, then col 8 rows 7, 5..0.
  const cells1: Array<[number, number]> = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  // Copy 2 MSB first: col 8 rows n-1..n-7, then row 8 cols n-8..n-1.
  const cells2: Array<[number, number]> = [];
  for (let r = n - 1; r >= n - 7; r--) cells2.push([r, 8]);
  for (let c = n - 8; c < n; c++) cells2.push([8, c]);
  const word = (cells: Array<[number, number]>) => cells.reduce((a, [r, c]) => (a << 1) | (dark(r, c) ? 1 : 0), 0);
  const f1 = word(cells1), f2 = word(cells2);
  expect(f2).toBe(f1);
  const fmt = f1 ^ 0b101010000010010;
  expect(polyMod(fmt, 0b10100110111, 10)).toBe(0);
  expect(fmt >> 13).toBe(0b00); // level M
  const mask = (fmt >> 10) & 7;

  if (ver >= 7) {
    let vb = 0;
    for (let i = 17; i >= 0; i--) { const r = Math.floor(i / 3), c = n - 11 + (i % 3); vb = (vb << 1) | (dark(r, c) ? 1 : 0); expect(dark(c, r)).toBe(dark(r, c)); }
    expect(vb >> 12).toBe(ver);
    expect(polyMod(vb, 0b1111100100101, 12)).toBe(0);
  }

  // Function-pattern map.
  const fn = (r: number, c: number): boolean => {
    if (r <= 8 && c <= 8) return true;
    if (r <= 8 && c >= n - 8) return true;
    if (r >= n - 8 && c <= 8) return true;
    if (r === 6 || c === 6) return true;
    if (ver >= 7 && ((r <= 5 && c >= n - 11 && c <= n - 9) || (c <= 5 && r >= n - 11 && r <= n - 9))) return true;
    const cs = CENTERS[ver];
    for (const ar of cs) for (const ac of cs) {
      const onFinder = (ar === 6 && ac === 6) || (ar === 6 && ac === cs[cs.length - 1]) || (ar === cs[cs.length - 1] && ac === 6);
      if (!onFinder && Math.abs(r - ar) <= 2 && Math.abs(c - ac) <= 2) return true;
    }
    return false;
  };
  const maskAt = (i: number, j: number): boolean => [
    (i + j) % 2 === 0, i % 2 === 0, j % 3 === 0, (i + j) % 3 === 0,
    (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0, ((i * j) % 2) + ((i * j) % 3) === 0,
    (((i * j) % 2) + ((i * j) % 3)) % 2 === 0, (((i * j) % 3) + ((i + j) % 2)) % 2 === 0,
  ][mask];

  // Zigzag: 2-wide strips from the right, first strip goes up, direction flips each strip; column 6 is skipped.
  const bits: number[] = [];
  let up = true;
  for (let col = n - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let t = 0; t < n; t++) {
      const r = up ? n - 1 - t : t;
      for (const c of [col, col - 1]) if (!fn(r, c)) bits.push((dark(r, c) ? 1 : 0) ^ (maskAt(r, c) ? 1 : 0));
    }
    up = !up;
  }
  const [ec, groups] = TABLE[ver];
  const sizes: number[] = [];
  for (const [cnt, d] of groups) for (let i = 0; i < cnt; i++) sizes.push(d);
  const total = sizes.reduce((a, b) => a + b, 0) + ec * sizes.length;
  expect(Math.floor(bits.length / 8)).toBe(total);
  const cw: number[] = [];
  for (let i = 0; i < total; i++) cw.push(parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2));

  // De-interleave and check every block's syndromes.
  const blocks = sizes.map(() => [] as number[]);
  let k = 0;
  for (let i = 0; i < Math.max(...sizes); i++) sizes.forEach((s, b) => { if (i < s) blocks[b].push(cw[k++]); });
  for (let i = 0; i < ec; i++) blocks.forEach((blk) => blk.push(cw[k++]));
  const data: number[] = [];
  blocks.forEach((blk, b) => {
    for (let s = 0; s < ec; s++) {
      let acc = 0;
      for (const v of blk) acc = mul(acc, GEXP[s]) ^ v;
      expect(acc).toBe(0);
    }
    data.push(...blk.slice(0, sizes[b]));
  });

  // Byte mode segment.
  const dbits = data.flatMap((v) => v.toString(2).padStart(8, '0').split('').map(Number));
  const take = (len: number, at: number) => parseInt(dbits.slice(at, at + len).join(''), 2);
  expect(take(4, 0)).toBe(0b0100);
  const cb = ver <= 9 ? 8 : 16, len = take(cb, 4);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = take(8, 4 + cb + i * 8);
  return new TextDecoder('utf-8', { fatal: true }).decode(out);
}

describe('QR encoder (W-wallet-qr)', () => {
  it('matches the published Reed-Solomon example (HELLO WORLD, 1-M)', () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
    expect(rsEncode(data, 10)).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  });

  it('format and version words match the standard tables', () => {
    expect(formatBits(0)).toBe(0b101010000010010);
    expect(formatBits(1)).toBe(0b101000100100101);
    expect(formatBits(6)).toBe(0b100111110010111);
    expect(formatBits(7)).toBe(0b100101010100000);
    expect(versionBits(7)).toBe(0b000111110010010100);
    expect(versionBits(10)).toBe(0b001010010011010011);
  });

  it('a wallet address reads back exactly, for every mask', () => {
    const addr = '0x2AEd70aA992a9652eE0A5B32F2073c32403e9555';
    for (let mask = 0; mask < 8; mask++) {
      const q = encodeQr(addr, mask);
      expect(q.mask).toBe(mask);
      expect(q.version).toBe(3);
      expect(read(q)).toBe(addr);
    }
    expect(read(encodeQr(addr))).toBe(addr);
  });

  it('every length from 0 to the maximum reads back (versions 1-10, UTF-8)', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    const seen = new Set<number>();
    for (let len = 0; len <= QR_MAX_BYTES; len++) {
      const s = Array.from({ length: len }, () => String.fromCharCode(32 + (rnd() % 95))).join('');
      const q = encodeQr(s);
      seen.add(q.version);
      expect(read(q)).toBe(s);
    }
    expect([...seen].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(read(encodeQr('ödeme → çalışıyor'))).toBe('ödeme → çalışıyor');
  });

  it('refuses text longer than version 10 holds', () => {
    expect(() => encodeQr('x'.repeat(QR_MAX_BYTES + 1))).toThrow(/too long/);
  });

  it('the SVG path covers exactly the dark modules', () => {
    const q = encodeQr('0x0000000000000000000000000000000000000001');
    const d = qrPath(q, 4);
    let area = 0;
    for (const m of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) area += Number(m[3]);
    expect(area).toBe(q.modules.reduce((a, b) => a + b, 0));
    expect(d.startsWith('M4 4h7')).toBe(true); // top row of the top-left finder after the quiet zone
  });
});
