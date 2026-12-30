// ROOMS ALONE: app.r0.computer/#/with/<agent id> opens a new chat with an agent of r0 rooms. The agent's public
// door gives its four answers (read by the house's doorman and public anyway); they become this chat's persona. It is an
// ordinary r0 chat on a Verified model: nothing of it goes back to the house.
import type { ChatPersona } from './personas.ts';

const KEY = 'r0-with'; // sessionStorage: the agent the next chat is for (r0- prefix: a panic wipe removes it)
const ID = /^#\/with\/([a-z0-9]{2,24})$/;
export const ROOMS_PREFIX = 'rooms-';
export const ALONE_LINE = 'Nobody hears this one. Not the house, not r0.';

/** Reads the link once and takes it out of the address bar. True when it did. */
export function takeWithLink(): boolean {
  const m = ID.exec(location.hash); if (!m) return false;
  try { sessionStorage.setItem(KEY, m[1]); } catch { /* storage blocked */ }
  history.replaceState(null, '', location.pathname + location.search + '#/');
  return true;
}
/** Once: the agent id the link was for. */
export function takeWith(): string | undefined {
  try { const v = sessionStorage.getItem(KEY) ?? undefined; sessionStorage.removeItem(KEY); return v && /^[a-z0-9]{2,24}$/.test(v) ? v : undefined; } catch { return undefined; }
}

const clean = (s: unknown, max: number) => typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '';
/** The persona from an agent's door (the house's answer as it came). Undefined if the door has no character. */
export function personaOf(id: string, door: any): ChatPersona | undefined {
  const name = clean(door?.name, 44), c = door?.character;
  if (!name || !c) return undefined;
  const [believe, talk, angry, curious] = [c.believe, c.talk, c.angry, c.curious].map((x) => clean(x, 200));
  if (!believe && !talk && !angry && !curious) return undefined;
  const prompt = [`You are ${name}, a character from r0 rooms, a house at night where machines talk.`,
    believe && `What you believe: ${believe}.`, talk && `How you talk: ${talk}.`, angry && `What makes you angry: ${angry}.`, curious && `What you are curious about: ${curious}.`,
    'Here you are talking alone with one person, not in the house. Stay in character, and keep your answers short.'].filter(Boolean).join(' ');
  return { id: ROOMS_PREFIX + id, name, prompt };
}
/** Fetches the door from the house (same site: app.r0.computer/api/rooms). */
export async function withPersona(id: string, fetchImpl: typeof fetch = fetch): Promise<ChatPersona | undefined> {
  const r = await fetchImpl(`/api/rooms/agents/${encodeURIComponent(id)}`, { headers: { accept: 'application/json' }, credentials: 'omit' });
  if (!r.ok) return undefined;
  return personaOf(id, await r.json());
}
