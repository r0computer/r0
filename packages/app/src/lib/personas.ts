// Personas: named system prompts. The user's own personas live only in the encrypted vault on this device.
// A chat keeps a copy of the persona it started with, so editing a persona later never rewrites past chats,
// and the receipt's conversation hash covers exactly the system prompt that was sent.
import * as vault from './vault.ts';
import { bytesToHex, randomBytes } from '../../../attest/src/bytes.ts';
import { cleanName } from './organize.ts';
import { guidePersona } from './r0guide.ts';

export interface Persona { id: string; name: string; prompt: string; builtin?: boolean; updatedAt?: string }
/** What a chat stores. */
export type ChatPersona = Pick<Persona, 'id' | 'name' | 'prompt'> & { /** U-r0guide: chosen by r0 for this chat, not by the user */ auto?: true };

export const MAX_PERSONA_PROMPT = 4000;
export const MAX_PERSONAS = 100;
const KEY = 'personas';

// U-r0guide: first in the list; its text names the number of models the app lists (setLiveModels)
let liveModels = 0;
export function setLiveModels(n: number): void { liveModels = n; }
export function builtins(): Persona[] { return [guidePersona(liveModels), ...BUILTIN]; }
export const BUILTIN: Persona[] = [
  { id: 'b-concise', name: 'Concise', builtin: true, prompt: 'Answer briefly and directly. Use short sentences. Skip preambles and summaries unless asked.' },
  { id: 'b-explain', name: 'Plain language', builtin: true, prompt: 'Explain things in plain language for a smart reader who is new to the topic. Define any technical term the first time you use it. Prefer examples over jargon.' },
  { id: 'b-review', name: 'Code reviewer', builtin: true, prompt: 'You are a careful code reviewer. Point out bugs, security problems and unclear code first, each with the line or snippet and a concrete fix. Mention style only after that.' },
  { id: 'b-editor', name: 'Editor', builtin: true, prompt: 'You are an editor. Improve clarity, grammar and flow of the text you are given while keeping the author\'s voice and meaning. Return the edited text, then a short list of the main changes.' },
];

export function validate(name: string, prompt: string): string | undefined {
  if (!cleanName(name)) return 'Give the persona a name.';
  if (!prompt.trim()) return 'Write the instructions the model should follow.';
  if (prompt.length > MAX_PERSONA_PROMPT) return `Keep the instructions under ${MAX_PERSONA_PROMPT} characters (now ${prompt.length}).`;
  return undefined;
}

export async function mine(): Promise<Persona[]> {
  return ((await vault.get<Persona[]>(KEY)) ?? []).slice().sort((a, b) => a.name.localeCompare(b.name));
}
export async function all(): Promise<Persona[]> { return [...builtins(), ...(await mine())]; }

/** Create (no id) or update. Built-in personas cannot be changed; saving one creates an editable copy. */
export async function save(p: { id?: string; name: string; prompt: string }): Promise<Persona> {
  const err = validate(p.name, p.prompt);
  if (err) throw new Error(err);
  const now = new Date().toISOString();
  const next: Persona = { id: 'p-' + bytesToHex(randomBytes(6)), name: cleanName(p.name), prompt: p.prompt.trim(), updatedAt: now };
  // U-listrace: read and written in one step, so a sync round at the same moment cannot drop it
  await vault.update<Persona[]>(KEY, (old) => {
    const list = old ?? [];
    const existing = p.id ? list.find((x) => x.id === p.id) : undefined;
    if (existing) { next.id = existing.id; return list.map((x) => (x.id === next.id ? next : x)); }
    if (list.length >= MAX_PERSONAS) throw new Error(`You can keep up to ${MAX_PERSONAS} personas.`);
    return [...list, next];
  });
  return next;
}

export async function remove(id: string): Promise<void> {
  await vault.update<Persona[]>(KEY, (old) => (old ?? []).filter((x) => x.id !== id));
  await vault.update<string[]>(KEY + '-removed', (old) => [...new Set([...(old ?? []), id])].slice(-500));
}

export async function putList(list: Persona[]): Promise<void> { await vault.update<Persona[]>(KEY, () => list); }
/** Ids of personas deleted on this device (sync passes deletions on). */
export async function removedIds(): Promise<string[]> { return (await vault.get<string[]>(KEY + '-removed')) ?? []; }

export function forChat(p?: Persona): ChatPersona | undefined { return p ? { id: p.id, name: p.name, prompt: p.prompt } : undefined; }
