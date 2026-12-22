// Shielded mode (S1c), the device side of one turn. A Shielded model runs at a provider that reads the text (no
// enclave), so before anything leaves the device every message of the request goes through lib/shield.ts: personal
// data becomes placeholders, and placeholders in the answer become the values again, here, as it streams.
//
// What stays on the device, in the encrypted vault: the chat's placeholder map (`chat.shield`), the words the user
// tapped to show in this chat, and the "always hide" list (names, company, project) for every Shielded chat.
//
// Switched off until r0's server lists Shielded models in /config (`shielded.models`), which it does only once a
// provider key exists and the owner has confirmed Shielded mode. Until then no Shielded model appears anywhere.
import * as vault from './vault.ts';
import type { Config, Model } from './api.ts';
import type { Chat, Msg } from './chats.ts';
import type { TurnHooks } from './send.ts';
import { toWire } from './send.ts';
import { dateLine } from '../../../attest/src/dateLine.ts';
import type { ChatMessage, ContentPart } from '../../../attest/src/client.ts';
import { findPersonal, shield, unshieldStream, emptyMap, type ShieldMap } from './shield.ts';

/** The chat's placeholder map plus the words the user chose to show in this chat. Never sent. */
export interface ChatShield extends ShieldMap { show?: string[]; /** words hidden by hand in this chat */ hide?: string[] }

/** The plain sentence on every Shielded surface. Never green, never "private". */
export const SHIELDED_LINE = 'Shielded: the provider reads the text, not who you are.';
export const MISSES_LINE = 'Removal runs on this device and does not catch everything: a name without a cue, an unusual address, or a detail that identifies someone in context can still reach the provider.';
export const NOT_YET = 'Shielded models are not switched on yet, so nothing was sent. Pick a Verified model.';

export function shieldedModels(c: Config | undefined): Model[] { return c?.shielded?.models ?? []; }
export function isShielded(c: Config | undefined, id: string): boolean { return shieldedModels(c).some((m) => m.id === id); }

// ---- "always hide" list, in the vault ----
const HIDE_KEY = 'shield-hide';
export const MAX_HIDE = 200;
export async function hideList(): Promise<string[]> { return (await vault.get<string[]>(HIDE_KEY)) ?? []; }
export function cleanTerm(t: string): string { return t.replace(/\s+/g, ' ').trim().slice(0, 100); }
export async function setHideList(list: string[]): Promise<string[]> {
  const seen = new Set<string>();
  const out = list.map(cleanTerm).filter((t) => t.length >= 2 && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase())).slice(0, MAX_HIDE);
  await vault.put(HIDE_KEY, out);
  return out;
}

/** Every text of a request with personal data swapped for placeholders. The map grows; the same value keeps its
 *  placeholder for the whole chat (earlier turns are swapped again the same way, since the chat stores the real text). */
export function shieldWire(wire: ChatMessage[], map: ChatShield, hide: string[]): { wire: ChatMessage[]; map: ChatShield } {
  let m: ShieldMap = { entries: [...map.entries] };
  const one = (text: string): string => {
    const spans = findPersonal(text, { hide: [...hide, ...(map.hide ?? [])], show: map.show, known: m.entries.map((e) => ({ kind: e.kind, value: e.value })) });
    const r = shield(text, spans, m);
    m = r.map;
    return r.text;
  };
  const out = wire.map((w): ChatMessage => ({
    ...w,
    content: typeof w.content === 'string' ? one(w.content) : w.content.flatMap((p): ContentPart[] => (p.type === 'text' ? [{ type: 'text', text: one(p.text) }] : [])), // no pictures go to a Shielded model
  }));
  return { wire: out, map: { ...m, ...(map.show?.length ? { show: map.show } : {}), ...(map.hide?.length ? { hide: map.hide } : {}) } };
}

/** What the provider would get for this chat, and the grown map. No cache tag (no shared enclave cache here), no pictures. */
export function shieldedRequest(chat: Chat, hide: string[], now = new Date()): { wire: ChatMessage[]; map: ChatShield } {
  const r = shieldWire(toWire(chat, undefined, false), chat.shield ?? emptyMap(), hide);
  const date = dateLine(now);
  const wire = r.wire[0]?.role === 'system'
    ? [{ role: 'system' as const, content: `${date}\n\n${r.wire[0].content as string}` }, ...r.wire.slice(1)]
    : [{ role: 'system' as const, content: date }, ...r.wire];
  return { wire, map: r.map };
}

/** The transport (S1d: the gateway's Shielded route through the same OHTTP relay, paid with blind credits). Until it
 *  exists, nothing is sent. Replaceable in tests. */
export type ShieldedTransport = (c: Config, a: { model: Model; messages: ChatMessage[]; signal?: AbortSignal }) => AsyncIterable<{ delta?: string; finish?: unknown }>;
let transport: ShieldedTransport | undefined;
export function setShieldedTransport(t: ShieldedTransport | undefined) { transport = t; }

/** One Shielded turn. The map is handed to `onShield` before anything is sent, so it is stored with the chat. */
export async function runShielded(c: Config, chat: Chat, model: Model, hooks: TurnHooks & { onShield?: (m: ChatShield) => void }, signal?: AbortSignal): Promise<Msg> {
  const base: Msg = { role: 'assistant', content: '', at: new Date().toISOString(), model: model.id, shielded: true };
  const { wire, map } = shieldedRequest(chat, await hideList().catch(() => []));
  hooks.onShield?.(map);
  if (!transport) return { ...base, error: NOT_YET };
  const back = unshieldStream(map);
  let text = '';
  try {
    for await (const ev of transport(c, { model, messages: wire, signal })) {
      if (ev.delta) { text += back.push(ev.delta); hooks.onDelta(text); }
    }
    text += back.end();
    if (signal?.aborted) return { ...base, content: text, stopped: true };
    return { ...base, content: text, at: new Date().toISOString() };
  } catch (e: any) {
    text += back.end();
    if (signal?.aborted) return { ...base, content: text, stopped: true };
    return { ...base, content: text, error: String(e?.message ?? e) };
  }
}
