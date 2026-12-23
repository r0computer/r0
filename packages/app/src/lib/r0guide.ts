// U-r0guide: people type "when $r0 on base?" into the app. The built-in persona "r0 guide" answers from the facts in
// src/r0facts.json (the same file the site's /token page is built from), with the number of models taken from the live
// list. A first message that asks about the token gets the guide on this device, with the usual persona label and one
// tap to turn it off. Nothing about this leaves the device except, as for any persona, inside the encrypted request.
import facts from '../r0facts.json';
import type { ChatPersona, Persona } from './personas.ts';

export const GUIDE_ID = facts.guide.id;

/** The four lines every launch, date, contract or "wen" question gets (U-r0guide-2), in this order: the bold line, who
 *  posts the date first, no contract address yet, what is live today. No model count here: in the live test a model
 *  once copied 21 as 23 while translating these lines. */
export function launchAnswer(): string {
  const t = facts.token, g = facts.guide;
  return [`**${t.noDate}**`, `- ${t.dateFirst}`, `- ${t.noAddress}`, `- ${g.appNoCount}`].join('\n');
}

/** The guide's instructions, with the number of models the app lists now (none known: no number). */
export function guidePrompt(models = 0): string {
  const g = facts.guide;
  return [g.firstRule, g.launchRule, launchAnswer(), g.language, g.other + (models > 0 ? ' ' + g.count.replace('{models}', String(models)) : '')].join('\n\n');
}

export function guidePersona(models = 0): Persona { return { id: GUIDE_ID, name: facts.guide.name, builtin: true, prompt: guidePrompt(models) }; }

/** True when a message asks about r0's token: "$r0", "$R0", "r0 token", "r0 coin", "r0's token", "r0 tokeni", and the
 *  crypto slang "wen token" / "wen launch" (in r0's own app these mean r0's token). */
export function mentionsR0Token(text: string): boolean {
  return /(^|[^\w$])\$r0(?![\w])/i.test(text) || /(^|[^\w])r0(?:'s|’s)?\s*(?:token|coin)/i.test(text)
    || /(^|[^\w])wen\s+(?:token|coin|launch|tge)\b/i.test(text);
}

/** The persona for the first message of a chat: the guide when the message asks about the token and the user chose
 *  none; else undefined (keep what the chat has). `auto` marks it as chosen by r0, so it is not carried to new chats. */
export function autoGuide(text: string, current: ChatPersona | undefined, firstMessage: boolean, models: number): ChatPersona | undefined {
  if (!firstMessage || current || !mentionsR0Token(text)) return undefined;
  const p = guidePersona(models);
  return { id: p.id, name: p.name, prompt: p.prompt, auto: true };
}
