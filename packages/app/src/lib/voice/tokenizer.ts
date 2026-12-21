// Turns Whisper token ids back into text: byte-level BPE decoding (the GPT-2 byte <-> unicode map), no network.

export const EOT = 50256;
export const SOT = 50257;
export const NO_TIMESTAMPS = 50362;

/** GPT-2's reversible map from bytes to printable unicode characters, inverted. */
function byteDecoder(): Map<string, number> {
  const bs: number[] = [];
  for (let i = 33; i <= 126; i++) bs.push(i);
  for (let i = 161; i <= 172; i++) bs.push(i);
  for (let i = 174; i <= 255; i++) bs.push(i);
  const cs = bs.slice();
  let n = 0;
  for (let b = 0; b < 256; b++) if (!bs.includes(b)) { bs.push(b); cs.push(256 + n++); }
  return new Map(bs.map((b, i) => [String.fromCharCode(cs[i]), b]));
}

export class Decoder {
  private idToToken: string[] = [];
  private bytes = byteDecoder();
  constructor(vocab: Record<string, number>) {
    for (const [tok, id] of Object.entries(vocab)) this.idToToken[id] = tok;
  }
  /** Text for ordinary tokens; special tokens (id >= EOT) are dropped. */
  decode(ids: number[]): string {
    const out: number[] = [];
    for (const id of ids) {
      if (id >= EOT) continue;
      const tok = this.idToToken[id];
      if (tok === undefined) continue;
      for (const ch of tok) { const b = this.bytes.get(ch); if (b !== undefined) out.push(b); }
    }
    return new TextDecoder().decode(new Uint8Array(out)).trim();
  }
}
