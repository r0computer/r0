// Pure helpers for send, edit-last and regenerate. They only reshape the local chat; nothing here touches the network.
import type { Chat, Msg } from './chats.ts';
import type { ImageAttachment } from './images.ts';
import { sameModelKey } from './sameModel.ts';
import { docFields, docsOf, imageFields, imagesOf } from './msgDocs.ts';

export type DocAttachment = { name: string; text: string; truncated?: boolean; pages?: number };

export function lastUserIndex(c: Chat): number {
  for (let i = c.messages.length - 1; i >= 0; i--) if (c.messages[i].role === 'user') return i;
  return -1;
}

/** Appends a user message. With editIndex (the last user message), that message and everything after it are replaced. */
export function withUserMessage(c: Chat, text: string, docs: DocAttachment[] = [], editIndex?: number, images: ImageAttachment[] = [], longer = false): Chat {
  const base = editIndex !== undefined && editIndex >= 0 && editIndex === lastUserIndex(c) ? c.messages.slice(0, editIndex) : c.messages;
  const m: Msg = { role: 'user', content: text, at: new Date().toISOString(), ...docFields(docs), ...imageFields(images), ...(longer ? { longer: true } : {}) };
  return { ...c, messages: [...base, m] };
}

/** The chat to re-run for "Regenerate": drops the last answer. A chat that ends in a question (the page was closed before
 *  the answer was complete) is asked again as it is. Undefined if there is no question to answer. */
export function forRegenerate(c: Chat): Chat | undefined {
  const n = c.messages.length;
  if (c.messages[n - 1]?.role === 'user') return { ...c };
  if (n < 2 || c.messages[n - 1].role !== 'assistant' || c.messages[n - 2].role !== 'user') return undefined;
  return { ...c, messages: c.messages.slice(0, -1) };
}

/** U-regenkeep: a new try (Regenerate, or an edited question) that brought no answer must not cost the user the answer
 *  they already had. True when the earlier messages are to be put back. */
export function keepEarlier(before: Msg[] | undefined, ans: Msg, alt?: Msg): boolean {
  const none = (m: Msg) => !!m.error || (!!m.stopped && !m.content);
  const had = before?.at(-1);
  return !!had && had.role === 'assistant' && !!(had.content || had.alt?.content) && none(ans) && (!alt || none(alt));
}

/** U-gonemodel: the model for a chat whose model is no longer offered: the same model under another provider's id
 *  if there is one, else the first in the list. */
export function replacementFor<M extends { id: string }>(models: M[], gone: string): M | undefined {
  const bare = (id: string) => id.slice(id.lastIndexOf('/') + 1).replace(/-TEE$/i, '').toLowerCase();
  return models.find((m) => bare(m.id) === bare(gone)) ?? models[0];
}

/** SA-shieldrefresh: a chat that Shielded models answered, while this tab has no Shielded list at all (the gateway's
 *  first seconds after a restart, or the provider's list unreadable for a while). Its model must not be swapped for a
 *  Verified one then: the list comes back with the next config read. */
export function waitsForShielded(c: { messages: { shielded?: boolean }[]; shield?: unknown }, shieldedListed: number): boolean {
  return shieldedListed === 0 && (!!c.shield || c.messages.some((m) => m.shielded));
}

/** What the composer is prefilled with when editing the last user message, or message `at`. */
export function editDraft(c: Chat, at?: number): { index: number; text: string; docs: DocAttachment[]; images: ImageAttachment[] } | undefined {
  const i = at ?? lastUserIndex(c);
  const m = c.messages[i];
  if (m?.role !== 'user') return undefined;
  return { index: i, text: m.content, docs: docsOf(m).map((d) => ({ name: d.name, text: d.text, ...(d.pages !== undefined ? { pages: d.pages } : {}), ...(d.truncated ? { truncated: true } : {}) })), images: imagesOf(m) };
}

/** Compare mode: make the second answer of message i the one follow-ups build on (the two answers swap places). */
export function useAlt(c: Chat, i: number): Chat {
  const m = c.messages[i];
  if (!m?.alt) return c;
  const { alt, ...main } = m;
  const messages = c.messages.slice();
  messages[i] = { ...alt, alt: main };
  return { ...c, messages };
}

/** Models a question can be compared against: verified (or demo) ones other than the current model. */
export function compareOptions<M extends { id: string; weights?: string }>(models: M[], ok: (id: string) => boolean, current: string): M[] {
  // U-picker: another model, not the same open weights at another provider, and each model once.
  const cur = models.find((m) => m.id === current);
  const seen = new Set(cur ? [sameModelKey(cur)] : []);
  return models.filter((m) => { const k = sameModelKey(m); if (m.id === current || seen.has(k) || !ok(m.id)) return false; seen.add(k); return true; });
}

/** The compare model to use: keep the user's choice while it is still valid, else the first option. */
export function compareTarget<M extends { id: string }>(options: M[], wanted?: string): string | undefined {
  return options.find((m) => m.id === wanted)?.id ?? options[0]?.id;
}
