// W-wallet-qr: r0's own QR code encoder (ISO/IEC 18004), small on purpose: byte mode, error correction level M,
// versions 1-10 (up to 213 bytes; a wallet address is 42). Runs on the device; nothing is sent anywhere.
// tests/unit/qr.test.ts decodes the result with an independent reader and checks a published Reed-Solomon vector.

/** Per version (index 1-10), level M: [EC codewords per block, blocks in group 1, data codewords per block in group 1,
 *  blocks in group 2, data codewords per block in group 2]. */
const M_BLOCKS: ReadonlyArray<readonly [number, number, number, number, number]> = [
  [0, 0, 0, 0, 0],
  [10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0], [18, 2, 32, 0, 0], [24, 2, 43, 0, 0],
  [16, 4, 27, 0, 0], [18, 4, 31, 0, 0], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37], [26, 4, 43, 1, 44],
];
const ALIGN: ReadonlyArray<readonly number[]> = [
  [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
];
export const QR_MAX_BYTES = 213;

export interface QrCode { version: number; size: number; mask: number; /** row-major, 1 = dark */ modules: Uint8Array }

// GF(256) with the QR polynomial x^8 + x^4 + x^3 + x^2 + 1.
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
{ let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; }
const gmul = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** Reed-Solomon error correction codewords for `data` (generator with roots alpha^0..alpha^(n-1)). */
export function rsEncode(data: ArrayLike<number>, n: number): number[] {
  let gen = [1];
  for (let i = 0; i < n; i++) {
    const next = new Array(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) { next[j] ^= gen[j]; next[j + 1] ^= gmul(gen[j], EXP[i]); }
    gen = next;
  }
  const rem = new Array(n).fill(0);
  for (let i = 0; i < data.length; i++) {
    const f = data[i] ^ rem[0];
    rem.shift(); rem.push(0);
    for (let j = 0; j < n; j++) rem[j] ^= gmul(gen[j + 1], f);
  }
  return rem;
}

/** BCH remainder of `value` (already shifted) by `poly`. */
function bch(value: number, poly: number): number {
  const top = 31 - Math.clz32(poly);
  while (value && 31 - Math.clz32(value) >= top) value ^= poly << (31 - Math.clz32(value) - top);
  return value;
}
export const formatBits = (mask: number) => { const d = (0b00 << 3) | mask; return ((d << 10) | bch(d << 10, 0x537)) ^ 0x5412; };
export const versionBits = (v: number) => (v << 12) | bch(v << 12, 0x1f25);

const dataCapacity = (v: number) => { const [, b1, d1, b2, d2] = M_BLOCKS[v]; return b1 * d1 + b2 * d2; };
const countBits = (v: number) => (v < 10 ? 8 : 16);

const MASKS: ReadonlyArray<(r: number, c: number) => boolean> = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (_r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** Encode `text` (UTF-8, byte mode, level M). Throws if it does not fit version 10. */
export function encodeQr(text: string, forceMask?: number): QrCode {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= 10 && 4 + countBits(version) + bytes.length * 8 > dataCapacity(version) * 8) version++;
  if (version > 10) throw new Error(`QR: text too long (${bytes.length} bytes, at most ${QR_MAX_BYTES})`);

  // Bit stream: mode 0100, count, bytes, terminator, pad to a byte, then 0xEC 0x11 pad codewords.
  const cap = dataCapacity(version), bits: number[] = [];
  const put = (val: number, len: number) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(0b0100, 4); put(bytes.length, countBits(version)); for (const b of bytes) put(b, 8);
  put(0, Math.min(4, cap * 8 - bits.length)); while (bits.length % 8) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  for (let p = 0; data.length < cap; p ^= 1) data.push(p ? 0x11 : 0xec);

  // Blocks, EC, interleave.
  const [ecn, b1, d1, b2, d2] = M_BLOCKS[version], blocks: number[][] = [], ecs: number[][] = [];
  let off = 0;
  for (let i = 0; i < b1 + b2; i++) { const len = i < b1 ? d1 : d2; const blk = data.slice(off, off + len); off += len; blocks.push(blk); ecs.push(rsEncode(blk, ecn)); }
  const code: number[] = [];
  for (let i = 0; i < Math.max(d1, d2); i++) for (const blk of blocks) if (i < blk.length) code.push(blk[i]);
  for (let i = 0; i < ecn; i++) for (const e of ecs) code.push(e[i]);

  const size = version * 4 + 17;
  const m = new Uint8Array(size * size), fixed = new Uint8Array(size * size);
  const set = (r: number, c: number, dark: boolean) => { m[r * size + c] = dark ? 1 : 0; fixed[r * size + c] = 1; };

  // Finder patterns with separators.
  for (const [fr, fc] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      const rr = fr + r, cc = fc + c;
      if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
      const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
      set(rr, cc, ring !== 2 && ring !== 4);
    }
  }
  // Timing patterns.
  for (let i = 8; i < size - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  // Alignment patterns (not over the finders).
  const al = ALIGN[version];
  for (const r of al) for (const c of al) {
    if ((r === 6 && c === 6) || (r === 6 && c === al[al.length - 1]) || (r === al[al.length - 1] && c === 6)) continue;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
  }
  // Reserve format areas (written per mask below), the dark module and version info.
  const writeFormat = (mask: number) => {
    const f = formatBits(mask), bit = (i: number) => ((f >>> i) & 1) === 1;
    // set(row, col). Copy 1: bits 0-7 down column 8, bits 8-14 leftwards along row 8 (bit 14 at row 8, col 0).
    for (let i = 0; i <= 5; i++) set(i, 8, bit(i));
    set(7, 8, bit(6)); set(8, 8, bit(7)); set(8, 7, bit(8));
    for (let i = 9; i < 15; i++) set(8, 14 - i, bit(i));
    // Copy 2: bits 0-7 along row 8 from the right edge, bits 8-14 down column 8 at the bottom.
    for (let i = 0; i < 8; i++) set(8, size - 1 - i, bit(i));
    for (let i = 8; i < 15; i++) set(size - 15 + i, 8, bit(i));
    set(size - 8, 8, true);
  };
  writeFormat(0);
  if (version >= 7) {
    const vb = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((vb >>> i) & 1) === 1, a = size - 11 + (i % 3), b = Math.floor(i / 3);
      set(a, b, dark); set(b, a, dark);
    }
  }

  // Data in the zigzag order: column pairs from the right, skipping the vertical timing column.
  let k = 0;
  const totalBits = code.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
      const c = right - j, upward = ((right + 1) & 2) === 0, r = upward ? size - 1 - vert : vert;
      if (fixed[r * size + c]) continue;
      m[r * size + c] = k < totalBits ? (code[k >>> 3] >>> (7 - (k & 7))) & 1 : 0; // remainder bits are 0
      k++;
    }
  }

  const apply = (mask: number) => {
    const out = m.slice();
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (!fixed[r * size + c] && MASKS[mask](r, c)) out[r * size + c] ^= 1;
    return out;
  };
  let best: Uint8Array | undefined, bestMask = 0, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    if (forceMask !== undefined && mask !== forceMask) continue;
    writeFormat(mask);
    const cand = apply(mask), s = penalty(cand, size);
    if (s < bestScore) { best = cand; bestScore = s; bestMask = mask; }
  }
  return { version, size, mask: bestMask, modules: best! };
}

/** The four penalty rules of the standard (lower is better). */
export function penalty(m: Uint8Array, size: number): number {
  let score = 0;
  const at = (r: number, c: number) => m[r * size + c];
  for (let pass = 0; pass < 2; pass++) {
    for (let a = 0; a < size; a++) {
      let run = 1;
      const line: number[] = [];
      for (let b = 0; b < size; b++) line.push(pass ? at(b, a) : at(a, b));
      for (let b = 1; b <= size; b++) {
        if (b < size && line[b] === line[b - 1]) run++;
        else { if (run >= 5) score += 3 + run - 5; run = 1; }
      }
      // 1:1:3:1:1 finder-like pattern with 4 light modules on either side (light outside the symbol counts).
      const px = (i: number) => (i < 0 || i >= size ? 0 : line[i]);
      for (let b = -4; b < size; b++) {
        const core = [1, 0, 1, 1, 1, 0, 1].every((v, i) => px(b + i) === v);
        if (!core) continue;
        const before = [1, 2, 3, 4].every((i) => px(b - i) === 0), after = [7, 8, 9, 10].every((i) => px(b + i) === 0);
        if (before) score += 40;
        if (after) score += 40;
      }
    }
  }
  for (let r = 0; r < size - 1; r++) for (let c = 0; c < size - 1; c++) {
    const v = at(r, c);
    if (v === at(r, c + 1) && v === at(r + 1, c) && v === at(r + 1, c + 1)) score += 3;
  }
  let dark = 0;
  for (const v of m) dark += v;
  score += Math.floor(Math.abs(dark * 20 - m.length * 10) / m.length) * 10;
  return score;
}

/** One SVG path ("M x y h1 v1 h-1 z" per dark module, merged into horizontal runs) for a code with a quiet zone. */
export function qrPath(q: QrCode, quiet = 4): string {
  let d = '';
  for (let r = 0; r < q.size; r++) {
    let c = 0;
    while (c < q.size) {
      if (!q.modules[r * q.size + c]) { c++; continue; }
      const start = c;
      while (c < q.size && q.modules[r * q.size + c]) c++;
      d += `M${start + quiet} ${r + quiet}h${c - start}v1h${start - c}z`;
    }
  }
  return d;
}
