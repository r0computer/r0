// NIGHT-3h: a long session must not outgrow the model.
// r0 code kept every message and every tool output (up to 60,000 characters each) for the whole session. After a few
// big files the request was longer than the model can read, the provider refused it, and every later message failed the
// same way until the user happened to type /clear. Now, before each request, the conversation is fitted to the model:
// older tool outputs are shortened first (oldest first; the model can run the tool again), then the oldest whole
// exchanges are left out. The current task (from the user's latest message on) is never left out, only its older tool
// outputs shortened. Rough count: about 3.2 characters a token (code and JSON pack fewer characters per token than prose).
import type { Msg } from './agent.ts';

export const CHARS_PER_TOKEN = 3.2;
/** r0's gateway takes at most 1.5 MB of encrypted body; NEAR's envelope is hex (two characters a byte). */
export const MAX_BODY_CHARS = 700_000;
export const STUB_KEEP = 300;
/** NIGHT-3aj: what a text weighs in "characters of English": the budget counts 3.2 of them a token and one a byte of
 *  r0's body. A character outside ASCII is 2 or more bytes in UTF-8; Cyrillic, Greek, Arabic or Hebrew (2 bytes) is
 *  about 2 characters a token, Chinese, Japanese, Korean and the rest of the plane (3 bytes) up to about 1 token each
 *  (counted as 4), an emoji (4 bytes, two halves here) 1 to 3 tokens. Counting them as 1 made such projects outgrow
 *  the model unseen. */
export function weigh(s: string): number {
  let n = s.length;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c >= 0x80) n += c < 0x800 ? 1 : 3; }
  return n;
}
const size = (x: unknown) => weigh(JSON.stringify(x));
export const roughTokens = (chars: number) => Math.ceil(chars / CHARS_PER_TOKEN);

/** Characters that fit: the model's context minus its answer and a tenth for the rough count, and the body limit. */
export function charBudget(context: number | undefined, maxOutput: number): number {
  const byContext = context && context > 0 ? Math.floor((context - maxOutput) * 0.9 * CHARS_PER_TOKEN) : Infinity;
  return Math.max(4_000, Math.min(byContext, MAX_BODY_CHARS));
}

/** NIGHT-3al: a cut by length can split a character outside the basic plane (an emoji) and leave half of it. JSON
 *  sends that as "\ud83d", which a model server in Python cannot encode, so the request fails (and every later one,
 *  as it stays in the conversation). Halves become U+FFFD. */
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export const wellFormed = (s: string) => s.replace(LONE, '\uFFFD');
export const stubOf = (content: string) => `[Output left out to fit the model's context. It began: ${wellFormed(content.slice(0, STUB_KEEP))}${content.length > STUB_KEEP ? '…' : ''}] Run the tool again if you need it.`;
const isStub = (c: unknown) => typeof c === 'string' && c.startsWith('[Output left out to fit');

export type Fit = { shortened: number; dropped: number; /** messages taken out (keepFrom moves back by this) */ removed: number; chars: number; fits: boolean; /** NIGHT-3ak: newest outputs cut to fit */ cut?: number };

/** Fits `messages` (changed in place) into `budget` characters together with `extra` (the tool list). `keepFrom` is the
 *  index of the current task's user message. */
export function fitMessages(messages: Msg[], keepFrom: number, budget: number, extra = 0): Fit {
  let chars = size(messages) + extra, shortened = 0, dropped = 0, removed = 0;
  if (chars <= budget) return { shortened, dropped, removed, chars, fits: true };
  // 1. tool outputs, oldest first; the newest one stays whole (the model is working on it)
  const lastTool = messages.map((m) => m.role).lastIndexOf('tool');
  for (let i = 0; i < messages.length && chars > budget; i++) {
    const m = messages[i];
    if (m.role !== 'tool' || i === lastTool || typeof m.content !== 'string' || isStub(m.content) || m.content.length <= STUB_KEEP + 120) continue;
    const before = size(m); m.content = stubOf(m.content); chars -= before - size(m); shortened++;
  }
  // 1b. NIGHT-3am: the model's own older tool calls. write_file carries the whole file in its arguments; long string
  // arguments become a short note (oldest first, the newest call whole), the JSON stays valid and keeps the path.
  const lastCall = messages.map((m) => m.role === 'assistant' && !!(m as any).tool_calls?.length).lastIndexOf(true);
  for (let i = 0; i < messages.length && chars > budget; i++) {
    const m = messages[i] as any;
    if (m.role !== 'assistant' || i === lastCall || !Array.isArray(m.tool_calls)) continue;
    for (const c of m.tool_calls) {
      if (chars <= budget) break;
      const a = c?.function?.arguments;
      if (typeof a !== 'string' || a.length <= STUB_KEEP + 200) continue;
      let o: unknown; try { o = JSON.parse(a); } catch { continue; }
      if (!o || typeof o !== 'object') continue;
      let changed = false;
      for (const [k, v] of Object.entries(o as Record<string, unknown>)) if (typeof v === 'string' && v.length > STUB_KEEP && !v.startsWith('[Left out to fit')) { (o as any)[k] = `[Left out to fit the model's context: ${v.length} characters. It began: ${wellFormed(v.slice(0, 120))}…]`; changed = true; }
      if (!changed) continue;
      const before = size(m); c.function.arguments = JSON.stringify(o); chars -= before - size(m); shortened++;
    }
  }
  // 2. the oldest whole exchanges (a user message and everything up to the next one), never the current task
  const start = messages[0]?.role === 'system' ? 1 : 0;
  while (chars > budget) {
    const next = messages.findIndex((m, i) => i > start && m.role === 'user');
    if (start >= keepFrom || next === -1 || next > keepFrom) break;
    const gone = messages.splice(start, next - start);
    keepFrom -= gone.length; removed += gone.length;
    chars -= gone.reduce((n, m) => n + size(m) + 1, 0);
    dropped++;
  }
  // 3. NIGHT-3ak: the newest tool output alone can be more than the model reads (a big file on a 16k model). It is cut
  // to the room left, at a line end, with a note; otherwise the request is refused, and again after /clear.
  let cut = 0;
  if (chars > budget && lastTool !== -1) {
    const i = messages.map((m) => m.role).lastIndexOf('tool'), m = messages[i];
    if (m && typeof m.content === 'string') {
      const room = weigh(m.content) - (chars - budget) - 400; // the note and JSON escapes
      if (room > 0) {
        let n = 0, k = 0;
        for (; k < m.content.length; k++) { const c = m.content.charCodeAt(k); n += c < 0x80 ? 1 : c < 0x800 ? 2 : 4; if (n > room) break; }
        const nl = m.content.lastIndexOf('\n', k);
        const keep = wellFormed(m.content.slice(0, nl > k / 2 ? nl : k));
        const lines = keep.split('\n').length;
        const before = size(m);
        m.content = `${keep}\n[Output cut to fit the model's context after ${lines} line${lines === 1 ? '' : 's'}. For a file, read the rest with a line range from line ${lines + 1}; for a command, narrow its output.]`;
        chars -= before - size(m); cut++;
      }
    }
  }
  return { shortened, dropped, removed, chars, fits: chars <= budget, cut };
}

export function fitNote(f: Fit, model: string): string {
  const parts = [f.shortened ? `${f.shortened} older tool output${f.shortened === 1 ? ' was' : 's were'} shortened` : '', f.dropped ? `the ${f.dropped} oldest exchange${f.dropped === 1 ? ' was' : 's were'} left out` : '', f.cut ? 'the newest tool output was cut' : ''].filter(Boolean);
  return `The conversation is getting longer than ${model} can read at once: ${parts.join(' and ')}. The model may read a file again. /clear starts a new conversation (files are kept).`;
}

const CONTEXT_ERROR = /context[ _-]?(length|window|size)|maximum context|too many tokens|(prompt|input)[^.]{0,40}too long|longer than the maximum|too large|\b413\b/i;
export const isContextError = (e: unknown) => (e as { status?: number })?.status === 413 || CONTEXT_ERROR.test(String((e as Error)?.message ?? e ?? ''));
export const contextErrorText = (model: string) => `This conversation is longer than ${model} can read at once. Type /clear to start a new one (your files are kept), or /model to pick a model with a larger context.`;
