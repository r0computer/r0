// Item 69: r0 hands each new checkpoint of its key log to independent witnesses with the standard add-checkpoint
// call (C2SP tlog-witness): "old <size>", the consistency proof from that size (base64 lines), a blank line, then the
// signed checkpoint. A witness answers with cosignature lines; r0 checks them against the witness's key and stores
// them for clients. 409 says which size the witness has: r0 retries once from there (never from a larger size).
// Witnesses are configured with R0_WITNESS_SUBMIT="URL|name+id+key,..." and none is configured until one accepts r0.
import { parseVkey, parseNote, verifyCosignature, base64, SIG_COSIGN_ED25519 } from '../../attest/src/note.ts';
import { bytesToHex } from '../../attest/src/bytes.ts';
import type { KeyLog } from './keyLog.ts';
import { log } from './log.ts';

export interface WitnessTarget { url: string; vkey: string }

export function parseTargets(s: string | undefined): WitnessTarget[] {
  const out: WitnessTarget[] = [];
  for (const x of (s ?? '').split(',').map((t) => t.trim()).filter(Boolean)) {
    const [url, vkey] = x.split('|');
    const v = parseVkey(vkey ?? '');
    if (!/^https:\/\/[^\s]+$/.test(url ?? '') || !v || v.type !== SIG_COSIGN_ED25519) throw new Error(`R0_WITNESS_SUBMIT: bad entry "${x}" (want https URL|standard witness key)`);
    out.push({ url: url.replace(/\/+$/, ''), vkey: vkey! });
  }
  return out;
}

export function addCheckpointBody(old: number, proof: Uint8Array[], checkpoint: string): string {
  return `old ${old}\n${proof.map((h) => base64(h) + '\n').join('')}\n${checkpoint}`;
}

export class WitnessSubmitter {
  private known = new Map<string, number>(); // size each witness last cosigned
  constructor(private keylog: KeyLog, private targets: WitnessTarget[], private fetchImpl: typeof fetch = fetch, private now: () => number = Date.now) {}

  /** One round: every witness gets the current checkpoint unless it already cosigned this size. */
  async round(): Promise<{ url: string; result: string }[]> {
    const out: { url: string; result: string }[] = [];
    for (const t of this.targets) {
      let result: string;
      try { result = await this.submit(t); } catch (e: any) { result = 'error: ' + String(e?.message ?? e).slice(0, 60); }
      out.push({ url: t.url, result });
      log({ event: 'witness_submit', reason: result.slice(0, 60), count: this.keylog.size });
    }
    return out;
  }

  private async submit(t: WitnessTarget, retried = false): Promise<string> {
    const note = this.keylog.checkpoint();
    if (!note) return 'no checkpoint key';
    const size = this.keylog.size;
    const old = this.known.get(t.url) ?? 0;
    if (old === size && this.keylog.cosignatures().some((c) => c.v === 2 && c.vkey === t.vkey && c.size === size)) return 'up to date';
    // No redirects (a configured https URL must not send r0 elsewhere) and a capped read (review 69a).
    const r = await this.fetchImpl(`${t.url}/add-checkpoint`, { method: 'POST', redirect: 'error', body: addCheckpointBody(old, this.keylog.consistencyFrom(old), note), signal: AbortSignal.timeout(15_000) });
    const text = await readCapped(r, 20_000);
    if (r.status === 409 && !retried) {
      const m = /^(0|[1-9]\d{0,15})\n?$/.exec(text.trim() + '\n');
      const theirs = m ? Number(m[1]) : NaN;
      if (!Number.isSafeInteger(theirs)) return 'conflict without a size';
      // A witness that has cosigned a larger tree than r0 has saw a log r0 does not have: never paper over that.
      if (theirs > size) return `witness has size ${theirs}, larger than the log (${size})`;
      this.known.set(t.url, theirs);
      return this.submit(t, true);
    }
    if (r.status !== 200) return `status ${r.status}`;
    // The response is cosignature lines for this checkpoint: verify with the witness key before storing.
    const v = parseVkey(t.vkey)!;
    const body = note.slice(0, note.lastIndexOf('\n\n') + 1);
    const lines = text.split('\n').filter(Boolean).slice(0, 16).map((l) => l + '\n');
    let lastErr: string | undefined;
    for (const line of lines) {
      const n = parseNote(body + '\n' + line);
      if (!n) continue;
      const res = verifyCosignature(n, v);
      if (typeof res !== 'object') continue;
      const root = bytesToHex(Uint8Array.from(atob(body.split('\n')[2]), (c) => c.charCodeAt(0)));
      const err = this.keylog.addCosig({ v: 2, vkey: t.vkey, size, root, time: res.time, line });
      if (err && err !== 'older than the stored cosignature') { lastErr = err; continue; } // try the other lines
      this.known.set(t.url, size);
      return `cosigned size ${size}`;
    }
    return lastErr ? `cosignature not stored: ${lastErr}` : 'no valid cosignature in the answer';
  }
}

/** Reads at most `max` bytes of a response body, then stops reading. */
async function readCapped(r: Response, max: number): Promise<string> {
  if (!r.body) return '';
  const rd = r.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  try {
    while (n < max) {
      const { value, done } = await rd.read();
      if (done) break;
      parts.push(value); n += value.length;
    }
  } finally { void rd.cancel().catch(() => {}); }
  const all = new Uint8Array(Math.min(n, max));
  let o = 0;
  for (const p of parts) { const k = Math.min(p.length, all.length - o); all.set(p.subarray(0, k), o); o += k; if (o >= all.length) break; }
  return new TextDecoder().decode(all);
}
