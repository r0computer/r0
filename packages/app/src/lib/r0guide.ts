// U-r0guide: people type "when $r0 on base?" into the app. The built-in persona "r0 guide" answers from the facts in
// src/r0facts.json (the same file the site's /token page is built from), with the number of models taken from the live
// list. A first message that asks about the token gets the guide on this device, with the usual persona label and one
// tap to turn it off. Nothing about this leaves the device except, as for any persona, inside the encrypted request.
import facts from '../r0facts.json';
import type { ChatPersona, Persona } from './personas.ts';

export const GUIDE_ID = facts.guide.id;

/** The guide's instructions, with the number of models the app lists now (none known: no number). */
export function guidePrompt(models = 0): string {
  const t = facts.token, g = facts.guide;
  return [g.style, t.noDate, t.dateFirst, t.noAddress, models > 0 ? g.app.replace('{models}', String(models)) : g.appNoCount].join(' ');
}

export function guidePersona(models = 0): Persona { return { id: GUIDE_ID, name: facts.guide.name, builtin: true, prompt: guidePrompt(models) }; }

/** True when a message asks about r0's token: "$r0", "$R0", "r0 token", "r0 coin", "r0's token", "r0 tokeni". */
export function mentionsR0Token(text: string): boolean {
  return /(^|[^\w$])\$r0(?![\w])/i.test(text) || /(^|[^\w])r0(?:'s|’s)?\s*(?:token|coin)/i.test(text);
}

/** The persona for the first message of a chat: the guide when the message asks about the token and the user chose
 *  none; else undefined (keep what the chat has). `auto` marks it as chosen by r0, so it is not carried to new chats. */
export function autoGuide(text: string, current: ChatPersona | undefined, firstMessage: boolean, models: number): ChatPersona | undefined {
  if (!firstMessage || current || !mentionsR0Token(text)) return undefined;
  const p = guidePersona(models);
  return { id: p.id, name: p.name, prompt: p.prompt, auto: true };
}
