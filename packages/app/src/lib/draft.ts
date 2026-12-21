// U-draft: text typed but not sent, kept as one record in the encrypted vault so a reload (or a phone closing the tab)
// does not lose it. Never kept for incognito or disappearing chats, never in backups or sync, and removed once sent.
import * as vault from './vault.ts';

const KEY = 'draft';
export const MAX_DRAFT = 200_000;

/** What may be stored for this state of the message box ('' = nothing; a stored draft is then removed). */
export function draftToKeep(text: string, c: { incognito?: boolean; ttl?: unknown }, editing: boolean): string {
  return c.incognito || c.ttl || editing || !text.trim() || text.length > MAX_DRAFT ? '' : text;
}
/** Text typed in an incognito or disappearing chat stays unstored when it is carried into another chat, until the box
 *  is empty again: turning incognito off must not write it to the disk. */
export function draftIsPrivate(before: boolean, text: string, c: { incognito?: boolean; ttl?: unknown }): boolean {
  return !!text.trim() && (before || !!c.incognito || !!c.ttl);
}
export async function loadDraft(): Promise<string> {
  const d = await vault.get<unknown>(KEY);
  return typeof d === 'string' ? d : '';
}
export async function keepDraft(text: string): Promise<void> { await (text ? vault.update<string>(KEY, () => text) : vault.del(KEY)); /* one queue: a late write cannot follow the delete */ }
