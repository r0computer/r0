// P6h: read an answer aloud. Each part of the text (at most ~600 characters) is sealed (EHBP, hybrid post-quantum key)
// to the Tinfoil router enclave this device has just checked and sent through r0's OHTTP relay; the WAV comes back
// sealed and is opened and played here. r0 sees sizes and timing only.
import { inUse } from './autoLock.ts';
import { sealRequest } from '../../../attest/src/ehbp.ts';
import { KEM_XWING, KEM_DHKEM_X25519 } from '../../../attest/src/hpke.ts';
import { ohttpFetch, collect } from '../../../attest/src/client.ts';
import { enc, dec, hexToBytes } from '../../../attest/src/bytes.ts';
import { ohttp, type Config } from './api.ts';
import { parseMarkdown, type Block, type Inline } from './markdown.ts';
import * as credits from './credits.ts';
import { verifyModel, pickable, type Verified } from './verify.ts';
import { strictMode, strictRefusal } from './strict.ts';
import type { AudioModel } from './transcribe.ts';

/** At most this many parts are read (about 12,000 characters); the rest is left out and the user is told. */
export const MAX_PARTS = 20;

/** The text-to-speech model to use: the first one offered. */
export function speakModel(c: Config): AudioModel | undefined { return c.audioModels?.find((m) => m.task === 'speak'); }

const say = (n: Inline[]): string => n.map((x) => {
  switch (x.t) {
    case 'text': case 'code': return x.v;
    case 'br': return '\n';
    case 'math': return x.display ? ' (formula left out) ' : x.v;
    case 'link': { const t = say(x.c); return /^(https?:\/\/|mailto:)/i.test(t) ? 'a link' : t; }
    default: return say(x.c);
  }
}).join('');

const sayBlock = (b: Block): string => {
  switch (b.t) {
    case 'p': case 'h': return say(b.c);
    case 'code': return '(code left out)';
    case 'math': return '(formula left out)';
    case 'hr': return '';
    case 'quote': return b.c.map(sayBlock).join('\n');
    case 'list': return b.items.map((it) => it.map(sayBlock).join('\n')).join('\n');
    case 'table': return [b.head, ...b.rows].map((r) => r.map((c) => say(c).replace(/\n/g, ' ')).join(', ')).join('\n');
  }
};

/** An answer as plain sentences for speech, from the same parser that shows it: code blocks and formulas are named, not
 *  read; links read as their text; a table row is read cell by cell. */
export function speechText(md: string): string {
  return parseMarkdown(md).map(sayBlock).join('\n')
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

/** Splits text into parts of at most `max` characters, at sentence ends where possible, else at spaces. */
export function splitForSpeech(text: string, max: number): string[] {
  const sentences = text.match(/[^\n]+?(?:(?<![.!?])[.!?]+["')\]]*(?=\s|$)|[\u3002\uff01\uff1f]+|(?=\n|$))\s*|\n+/g)?.map((s) => s.replace(/\s+/g, ' ')).filter((s) => s.trim()) ?? [];
  const parts: string[] = [];
  let cur = '';
  const push = () => { if (cur.trim()) parts.push(cur.trim()); cur = ''; };
  for (let s of sentences) {
    while (s.length > max) { // one very long sentence: cut at the last space before the limit
      const cut = s.lastIndexOf(' ', max) > max / 2 ? s.lastIndexOf(' ', max) : max;
      push(); parts.push(s.slice(0, cut).trim()); s = s.slice(cut);
    }
    if ((cur + s).length > max) push();
    cur += s;
  }
  push();
  return parts;
}

/** What reading `md` aloud costs before anything is sent. */
export function speechPlan(md: string, m: AudioModel): { parts: string[]; credits: number; cut: boolean } {
  const all = splitForSpeech(speechText(md), m.maxChars ?? 600);
  const parts = all.slice(0, MAX_PARTS);
  return { parts, credits: parts.length * m.credits, cut: all.length > parts.length };
}

export function isWav(b: Uint8Array): boolean { return b.length > 44 && dec.decode(b.subarray(0, 4)) === 'RIFF' && dec.decode(b.subarray(8, 12)) === 'WAVE'; }

/** Checks the router enclave (once per call), pays, sends one sealed part and returns the WAV. */
export async function synthesize(c: Config, m: AudioModel, text: string, o: { voice?: string; incognito?: boolean; signal?: AbortSignal; v?: Verified; check?: (c: Config, id: string, force: boolean) => Promise<Verified> } = {}): Promise<{ wav: Uint8Array; v: Verified }> {
  if (!text.trim()) throw new Error('Nothing to read.');
  if (text.length > (m.maxChars ?? 600)) throw new Error('This part is too long to read.');
  const v = o.v ?? await (o.check ?? verifyModel)(c, m.id, strictMode());
  if (!pickable(v) || !v.identity?.e2eeKey) throw new Error(`The text-to-speech enclave did not pass its check, so nothing was sent. ${v.summary ?? ''}`.trim());
  if (strictMode()) { const why = strictRefusal(v as any); if (why) throw new Error(why); }
  const voice = o.voice && m.voices?.includes(o.voice) ? o.voice : m.voices?.[0];
  const body = enc.encode(JSON.stringify({ model: m.id.slice(m.id.indexOf('/') + 1), input: text, voice, response_format: 'wav' }));
  const s = sealRequest(v.identity.e2eeKem === 'x25519' ? KEM_DHKEM_X25519 : KEM_XWING, hexToBytes(v.identity.e2eeKey), body);
  if (o.signal?.aborted) throw new DOMException('stopped', 'AbortError');
  const purse = await credits.purseFor(c, m.credits); // MAIN2-c: one pocket per request, free and test credits first
  const tokens = await purse.take(c, m.credits, m.id, !!o.incognito);
  if (tokens.length !== m.credits) throw new Error('You are out of credits. Get free daily credits or buy more in Credits.');
  try {
    const headers: [string, string][] = [['x-r0-model', m.id], ['x-r0-credits', tokens.join(',')], ['ehbp-encapsulated-key', s.encHex], ['x-r0-enclave-host', v.identity.host ?? ''], ['x-r0-content-type', 'application/json']];
    const res = await ohttpFetch(ohttp(c), 'POST', '/v1/audio', headers, s.body);
    const raw = await collect(res.body);
    const nonce = res.headers.find(([k]) => k.toLowerCase() === 'ehbp-response-nonce')?.[1];
    if (res.status !== 200 || !nonce) {
      let j: any; try { j = JSON.parse(dec.decode(nonce ? concat(s.responseOpener(nonce).push(raw, true)) : raw)); } catch { j = undefined; }
      const why = typeof j?.error === 'string' ? j.error : j?.error?.message ?? `error ${res.status}`;
      throw Object.assign(new Error(`Reading aloud failed: ${String(why).slice(0, 200)}`), { status: res.status });
    }
    const wav = concat(s.responseOpener(nonce).push(raw, true));
    if (!isWav(wav)) throw new Error('The reply was not WAV audio: refused.');
    return { wav, v };
  } catch (e) {
    await purse.afterFailure(c, tokens, e, m.id, !!o.incognito).catch(() => {}); // like chat (U-refund)
    throw e;
  }
}

function concat(a: Uint8Array[]): Uint8Array { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; }

/** 10 ms of silence (8 kHz, 8-bit), to unlock audio during the tap. */
const SILENT_WAV = 'data:audio/wav;base64,UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';

/** Reads parts one after another: the next part is fetched while the current one plays. Only one reader at a time. */
export class SpeechPlayer {
  private ctl = new AbortController();
  private audio?: HTMLAudioElement;
  private urls: string[] = [];
  stopped = false;
  constructor(private c: Config, private m: AudioModel, private parts: string[], private o: { voice?: string; incognito?: boolean; onState?: (s: { part: number; of: number; phase: 'fetching' | 'playing' | 'done' | 'error'; error?: string }) => void; play?: (url: string, signal: AbortSignal) => Promise<void> }) {}
  /** Call inside the click: Safari on iPhone plays later audio only on an element that started playing during a tap. */
  unlock() {
    if (this.o.play || typeof Audio === 'undefined') return;
    const a = new Audio(SILENT_WAV); this.audio = a;
    a.play().catch(() => {});
  }
  stop() { if (this.stopped) return; this.stopped = true; this.o.onState?.({ part: 0, of: this.parts.length, phase: 'done' }); this.ctl.abort(); this.audio?.pause(); for (const u of this.urls) URL.revokeObjectURL(u); this.urls = []; }
  /** Plays one WAV; `started` runs once sound has begun (the next part is fetched only then). */
  private playUrl(url: string, started: () => void): Promise<void> {
    inUse(); // listening counts as use (U-autolock)
    if (this.o.play) { started(); return this.o.play(url, this.ctl.signal); }
    return new Promise((resolve, reject) => {
      const a = this.audio ?? new Audio(); this.audio = a;
      a.src = url;
      a.onended = () => resolve();
      a.onerror = () => reject(new Error('This browser could not play the audio.'));
      this.ctl.signal.addEventListener('abort', () => resolve(), { once: true });
      a.play().then(started, (e) => reject(new Error(`This browser could not play the audio (${e?.message ?? e}).`)));
    });
  }
  async run(): Promise<void> {
    const st = this.o.onState ?? (() => {});
    const n = this.parts.length;
    let v: Verified | undefined;
    const fetchPart = async (i: number) => { const r = await synthesize(this.c, this.m, this.parts[i], { voice: this.o.voice, incognito: this.o.incognito, signal: this.ctl.signal, v }); v = r.v; return r.wav; };
    try {
      st({ part: 1, of: n, phase: 'fetching' });
      let next: Promise<Uint8Array> | undefined = fetchPart(0);
      for (let i = 0; i < n && !this.stopped; i++) {
        const wav = await next!;
        if (this.stopped) return;
        next = undefined;
        const prefetch = () => { if (i + 1 < n && !this.stopped) { next = fetchPart(i + 1); next.catch(() => {}); } }; // awaited in the next round
        const url = URL.createObjectURL(new Blob([wav as BlobPart], { type: 'audio/wav' })); this.urls.push(url);
        st({ part: i + 1, of: n, phase: 'playing' });
        await this.playUrl(url, prefetch);
        if (!next && i + 1 < n && !this.stopped) prefetch();
        URL.revokeObjectURL(url);
      }
      if (!this.stopped) st({ part: n, of: n, phase: 'done' });
    } catch (e: any) {
      if (!this.stopped) st({ part: 0, of: n, phase: 'error', error: e?.message ?? String(e) });
    }
  }
}
