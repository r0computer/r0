// U-long: what fits into one message. The gateway takes at most 1.5 MB of encrypted body, and a model reads at most its
// context size. Pure functions, no network: the app says what does not fit instead of leaving a chat that only fails.
import { docsOf, imagesOf } from './msgDocs.ts';
import { IN_BACKGROUND_TEXT, NO_CONNECTION, NO_CONNECTION_TEXT } from './netError.ts';
import type { Chat, Msg } from './chats.ts';

export const MAX_BODY = 1_500_000;
/** Bytes of readable request that fit into MAX_BODY. NEAR's envelope is hex (two characters a byte), the others are not. */
export const plainBudget = (e2ee?: string): number => (e2ee === 'ehbp' || e2ee === 'chutes-v1' ? 1_450_000 : 730_000);

const bytes = (s: string) => new TextEncoder().encode(JSON.stringify(s)).length;

/** Messages whose pictures do not fit any more, oldest first out. The pictures of the last question are always kept. */
export function imagesLeftOut(messages: Msg[], budget: number): Set<Msg> {
  const out = new Set<Msg>();
  const withImage = messages.filter((m) => m.role === 'user' && m.image && !m.error);
  if (!withImage.length) return out;
  let used = messages.reduce((n, m) => n + (m.error && !m.content ? 0 : bytes(m.content) + docsOf(m).reduce((k, d) => k + bytes(d.text) + 200, 0) + 100), 2000);
  const last = [...messages].reverse().find((m) => m.role === 'user');
  let full = false;
  for (const m of withImage.reverse()) {
    const n = imagesOf(m).reduce((k, i) => k + i.data.length + 100, 0);
    if (m !== last && (full || used + n > budget)) { full = true; out.add(m); } else used += n;
  }
  return out;
}

/** Rough number of tokens in what would be sent (about four characters each; pictures not counted). */
/** NIGHT-1ap: a text's length in "characters of English" (four a token). Chinese, Japanese, Korean and the rest of the
 *  plane are about a token each (counted 4), Cyrillic, Greek, Arabic or Hebrew about two characters a token (counted 2);
 *  as plain characters a long paste in those scripts looked four times shorter and the "too long" note never came. */
export function weigh(s: string): number {
  let n = s.length;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c >= 0x80) n += c < 0x800 ? 1 : 3; }
  return n;
}
export function roughTokens(c: Pick<Chat, 'messages' | 'persona'> & Partial<Pick<Chat, 'memory'>>, more = 0): number {
  const chars = c.messages.reduce((n, m) => n + (m.error && !m.content ? 0 : weigh(m.content) + docsOf(m).reduce((k, d) => k + weigh(d.text), 0)), weigh(c.persona?.prompt ?? '') + (c.memory ?? []).reduce((k, x) => k + weigh(x.text) + 3, 0) + more);
  return Math.round(chars / 4);
}

export const CUT_OFF_TEXT = 'The connection ended before the answer was complete. Check your connection and try again.';
export const TOO_BIG = 'This message is too large to send: the text, documents and pictures of this chat together are over the limit. Nothing was sent. Start a new chat, or attach a smaller file.';

const PROVIDER_BUSY = /overload|rate[ _-]?limit|too many requests|capacity|temporarily unavailable|exponential backoff/i;
/** The same sentence the gateway sends for a provider that refused a message as overloaded (providerBusy.ts). */
export const busyText = (name: string): string => `${name} is busy at its provider right now, so it did not answer. Your credits were not used. Try again in a few minutes, or pick another model.`;
const CONTEXT_ERROR = /context[ _-]?(length|window|size)|maximum context|too many tokens|(prompt|input)[^.]{0,40}too long|longer than the maximum/i;
/** A provider's "too long for this model" answer, or a browser's network error, in plain words; anything else unchanged. */
export function plainLimitError(message: string, status: number | undefined, model: { name?: string; id: string }, how: { started?: boolean; background?: boolean } = {}): string {
  if (status === 413) return TOO_BIG;
  if (status === 402 && /already spent/.test(message)) return 'One of your credits had been used before, so nothing was sent. Try again.';
  const lost = NO_CONNECTION.test(message.trim()) || /^(answer stream was cut off\b|ohttp: (truncated chunked response|response too short)$)/i.test(message.trim());
  // NIGHT-1k: the page was hidden while the request ran (the phone closed it), or the answer had already started (r0
  // was reached, so "could not be reached" would be wrong)
  if (lost && status === undefined && how.background) return how.started ? IN_BACKGROUND_TEXT : `${IN_BACKGROUND_TEXT} Try again.`;
  if (lost && how.started) return CUT_OFF_TEXT;
  if (NO_CONNECTION.test(message.trim())) return NO_CONNECTION_TEXT;
  // NIGHT-1j: a provider's "overloaded, retry with exponential backoff" (a refusal before any answer: credits back)
  if ((status === 429 && !/^slow down$/i.test(message.trim())) || (status === 503 && PROVIDER_BUSY.test(message))) return busyText(model.name ?? model.id);
  // SA-netdrop: a connection that broke mid-answer was shown in the code's own words
  if (/^(answer stream was cut off\b|ohttp: (truncated chunked response|response too short)$)/i.test(message.trim())) return CUT_OFF_TEXT;
  if (!CONTEXT_ERROR.test(message)) return message;
  return `This chat is longer than ${model.name ?? model.id} can read at once. Start a new chat, attach a shorter document, or pick a model with a larger context in the model list.`;
}
