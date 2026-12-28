// Shielded mode (S1c), the device side of one turn. A Shielded model runs at a provider that reads the text (no
// enclave), so before anything leaves the device every message of the request goes through lib/shield.ts: personal
// data becomes placeholders, and placeholders in the answer become the values again, here, as it streams.
//
// What stays on the device, in the encrypted vault: the chat's placeholder map (`chat.shield`), the words the user
// tapped to show in this chat, and the "always hide" list (names, company, project) for every Shielded chat.
//
// Switched off until r0's server lists Shielded models in /config (`shielded.models`), which it does only once a
// provider key exists and the owner has confirmed Shielded mode (gateway shielded.ts). Until then none appears anywhere.
import * as vault from './vault.ts';
import type { Config, Model } from './api.ts';
import type { Chat, Msg } from './chats.ts';
import type { TurnHooks } from './send.ts';
import { toWire } from './send.ts';
import { dateLine } from '../../../attest/src/dateLine.ts';
import type { ChatMessage, ContentPart } from '../../../attest/src/client.ts';
import { findPersonal, shield, unshieldStream, emptyMap, looksSensitive, summary as summaryOf, loadShieldWords, type ShieldMap } from './shield.ts';
import { ohttp } from './api.ts';
import * as credits from './credits.ts';
import { creditsFor } from '../../../attest/src/client.ts';
import { shieldedChat } from '../../../attest/src/shieldedChat.ts';
import { sealShielded } from '../../../attest/src/shieldSealRequest.ts'; // PHALA-shield: here, not in sealTurn (see that file)
import { stallGuard } from './stallGuard.ts';
import { MAX_BODY, TOO_BIG, plainLimitError } from './limits.ts';
import { backgroundMark, wasInBackground } from './netError.ts';
import { takeTicket, giveBackTicket, invite } from './shieldTickets.ts';
import { inTrial, takeTrial, giveBackTrial, NOT_IN_TRIAL } from './shieldTrial.ts';

/** The chat's placeholder map plus the words the user chose to show in this chat. Never sent. */
export interface ChatShield extends ShieldMap { show?: string[]; /** words hidden by hand in this chat */ hide?: string[]; /** S1-ux: a Shielded message went out in this chat (the preview is not forced again) */ sent?: boolean }

/** The plain sentence on every Shielded surface. Never green, never "private". */
export const SHIELDED_TEXT = 'The provider reads the text. Personal details we detect are swapped on your device first.';
export const SHIELDED_LINE = `Shielded: ${SHIELDED_TEXT}`;
/** APP-words: the new-chat screen with a Shielded model picked. The Verified text (enclave, r0 can't read) is false here. */
export const SHIELDED_EMPTY = "Shielded: this model runs at an outside provider, not in a verified hardware enclave, and the provider reads your question. Personal details we detect are swapped for placeholders on this device first, but some can be missed. r0's gateway passes the swapped text on to the provider. Only your chat history stays here.";
/** The Verified text of the same screen (kept as it was). */
export const VERIFIED_EMPTY = "The model runs on a remote server inside a verified hardware enclave, not on this device. Messages are encrypted on your device to that enclave, so r0 can't read them. Only your chat history stays here.";
/** APP-words: how a message or file travels to a Shielded model, for the prompt guard and the attachment chips. */
export const SHIELDED_TRAVEL = "The provider reads it after the details we detect are swapped on this device (some can be missed), and r0's gateway passes the swapped text on";
export const MISSES_LINE = 'Removal runs on this device and does not catch everything: a name written in small letters, an unusual address, or a detail that identifies someone in context can still reach the provider.';
export const THOUGHT_TOO_LONG = 'The model used its whole length limit thinking and wrote no answer. Try a shorter question, or another model.';
export const NOT_YET = 'Shielded models are not switched on, so nothing was sent. Pick a Verified model.';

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
  // U-shieldmemory: memory notes are facts about the user, so they never go to a provider that reads the text (also
  // when the chat picked them on a Verified model before switching). The persona goes: the user picked it for the chat.
  const r = shieldWire(toWire({ ...chat, memory: undefined }, undefined, false), chat.shield ?? emptyMap(), hide);
  const date = dateLine(now);
  const wire = r.wire[0]?.role === 'system'
    ? [{ role: 'system' as const, content: `${date}\n\n${r.wire[0].content as string}` }, ...r.wire.slice(1)]
    : [{ role: 'system' as const, content: date }, ...r.wire];
  return { wire, map: { ...r.map, sent: true } };
}

/** The transport: the gateway's Shielded route through the same OHTTP relay, paid with blind credits (S1d).
 *  Replaceable in tests. `credits` is called once the body size is known. */
export type ShieldedTransport = (c: Config, a: { model: Model; messages: ChatMessage[]; signal?: AbortSignal; /** one invite ticket (S1d part 2) */ ticket?: string; /** S1-trial: one free trial token instead of ticket and credits */ trial?: string; credits: (bodyBytes: number) => Promise<string[]> }) => AsyncIterable<{ delta?: string; reasoning?: string; record?: Msg['shieldRecord']; finish?: { reason?: string } | unknown }>;
/** PHALA-shield: with a forwarder build in /config the text is sealed to the forwarder enclave (sealTurn.ts, loaded then). */
const relayTransport: ShieldedTransport = (c, a) => {
  const maxTokens = a.trial ? Math.min(a.model.maxOutput, c.shielded?.trial?.maxOutput ?? 800) : a.model.maxOutput;
  if (c.shielded?.seal?.compose?.length) return (async function* () { if (!loadSealed) throw Object.assign(new Error('Nothing was sent: the sealed path is not loaded.'), { notSent: true, sealRefused: true }); const { sealedTransport } = await loadSealed(); yield* sealedTransport(c, { ...a, maxTokens }, sealShielded); })();
  return shieldedChat(ohttp(c), { model: a.model.id, messages: a.messages, maxTokens, ticket: a.ticket, trial: a.trial, credits: a.credits, signal: a.signal });
};
/** PHALA-shield: App.tsx sets this at load (its import list already names the checker's files; a lazy import here
 *  would add a second such list to the first screen's code). */
let loadSealed: (() => Promise<typeof import('./sealTurn.ts')>) | undefined;
export function setSealedLoader(f: typeof loadSealed) { loadSealed = f; }
let transport: ShieldedTransport = relayTransport;
export function setShieldedTransport(t: ShieldedTransport | undefined) { transport = t ?? relayTransport; }

/** One Shielded turn. The map is handed to `onShield` before anything is sent, so it is stored with the chat. */
export async function runShielded(c: Config, chat: Chat, model: Model, hooks: TurnHooks & { onShield?: (m: ChatShield) => void }, signal?: AbortSignal): Promise<Msg> {
  const base: Msg = { role: 'assistant', content: '', at: new Date().toISOString(), model: model.id, shielded: true };
  await loadShieldWords(); // REVIEW-B: names without a cue need the word lists (loaded once)
  const { wire, map } = shieldedRequest(chat, await hideList().catch(() => []));
  hooks.onShield?.(map);
  const back = unshieldStream(map), backR = unshieldStream(map); // U-shieldthink: the reasoning gets the values back too
  const quiet = !!chat.incognito;
  let record: Msg['shieldRecord'], text = '', reasoning = '', finReason = '', taken: string[] = [], fin = false, ticket: string | undefined, trial: string | undefined;
  const mark = backgroundMark(); // NIGHT-1k
  // S1-trial: without an invite, a trial model is paid with one free trial token (no ticket, no credits)
  const useTrial = !!c.shielded?.trial && !(await invite().catch(() => undefined));
  if (useTrial) {
    if (!inTrial(c, model.id)) return { ...base, error: NOT_IN_TRIAL };
    try { trial = await takeTrial(c); }
    catch (e: any) { return { ...base, error: String(e?.message ?? e) }; }
  }
  // S1d part 2: one invite ticket per message, taken before any credit (no invite: nothing is sent or spent)
  else if (c.shielded?.ticketKey) {
    try { ticket = await takeTicket(c); }
    catch (e: any) { return { ...base, error: String(e?.message ?? e) }; }
  }
  const pay = async (n: number) => {
    if (signal?.aborted) throw Object.assign(new Error('stopped'), { notSent: true });
    if (n > MAX_BODY) throw Object.assign(new Error(TOO_BIG), { status: 413 });
    // S1f: bought Shielded credits only (own key); Verified credits are never spent here
    return (taken = await credits.shielded.take(c, creditsFor(model.credits, n, model.creditsPer64k), model.id, quiet));
  };
  try {
    for await (const ev of stallGuard((sig) => transport(c, { model, messages: wire, signal: sig, ticket, trial, credits: pay }), signal)) { // SA-netdrop
      if (ev.delta) { text += back.push(ev.delta); hooks.onDelta(text); }
      if (ev.reasoning) { reasoning += backR.push(ev.reasoning); hooks.onReasoning?.(reasoning); }
      if (ev.record) record = ev.record;
      if (ev.finish) { fin = true; finReason = String((ev.finish as any)?.reason ?? ''); }
    }
    text += back.end();
    if (reasoning) { reasoning += backR.end(); hooks.onReasoning?.(reasoning); }
    const r = { ...(reasoning ? { reasoning } : {}), ...(record ? { shieldRecord: record } : {}) };
    if (signal?.aborted) return { ...base, ...r, content: text, stopped: true };
    // U-shieldthink: a thinking model can use its whole length limit before the first word of the answer
    if (fin && finReason === 'length' && !text.trim()) return { ...base, ...r, content: '', at: new Date().toISOString(), error: THOUGHT_TOO_LONG };
    return { ...base, ...r, content: text, at: new Date().toISOString(), ...(fin ? {} : { error: 'The answer was cut off.' }) };
  } catch (e: any) {
    text += back.end();
    // credits of a request that never started come back (same rules as for Verified models)
    await credits.shielded.afterFailure(c, taken, text ? { started: true } : e, model.id, quiet).catch(() => {});
    // The gateway answered without spending the ticket (it refuses before using it, and gives it back when the provider
    // fails). A refused ticket (401) or a lost answer: the ticket is dropped (more come with the invite).
    // S1-trial: the gateway refuses before spending, or gives the token back when the provider fails; a refused token (402) is dropped
    if (trial && !text && ((typeof e?.status === 'number' && e.status !== 402 && !e?.started) || e?.notSent)) await giveBackTrial(c, trial).catch(() => {});
    if (ticket && !text && ((typeof e?.status === 'number' && e.status !== 401 && !e?.started) || e?.code === 'no-credits' || e?.notSent)) await giveBackTicket(c, ticket).catch(() => {}); // S1f: not enough Shielded credits = nothing sent
    if (signal?.aborted) return { ...base, content: text, stopped: true };
    const msg = e?.sealRefused ? String(e.message) : e?.code === 'no-credits' ? 'Not enough Shielded credits. Shielded models take only bought Shielded credits (there is no free tier): buy some in Credits. Nothing was sent.'
      : e?.status === 404 ? NOT_YET
      : plainLimitError(String(e?.message ?? e), e?.status, model, { started: !!(text || reasoning), background: wasInBackground(mark) });
    return { ...base, content: text, error: msg };
  }
}

/** S1-ux: the setting "Always show before sending" (Settings, under Shielded). Off: the preview opens only when needed. */
const ALWAYS_KEY = 'r0-shield-always-preview';
export function alwaysPreview(): boolean { try { return localStorage.getItem(ALWAYS_KEY) === '1'; } catch { return true; } }
export function setAlwaysPreview(on: boolean): void { try { if (on) localStorage.setItem(ALWAYS_KEY, '1'); else localStorage.removeItem(ALWAYS_KEY); } catch { /* stays on its default */ } }

/** S1-ux: does this message need the full preview before it is sent? Yes for the first Shielded message of a chat,
 *  when the draft (or an attached document, or the chat's instructions) has a value or a kind of detail this chat has
 *  not hidden before, when it looks sensitive, and always with the setting on. Otherwise it is sent at once and one
 *  line says what was hidden. `texts`: the draft, then documents and instructions. */
export function needsPreview(map: ChatShield | undefined, texts: string[], always: string[], alwaysOn: boolean): { show: boolean; why: 'setting' | 'first' | 'new' | 'sensitive' | ''; line: string } {
  const m: ChatShield = map ?? { entries: [] };
  const found = texts.filter(Boolean).flatMap((t) => findPersonal(t, { hide: [...always, ...(m.hide ?? [])], show: m.show, known: m.entries.map((e) => ({ kind: e.kind, value: e.value })) }));
  const line = found.length ? `${summaryCap(summaryOf(found))} hidden` : 'Nothing found to hide';
  if (alwaysOn) return { show: true, why: 'setting', line };
  if (!map || !map.entries.length && !(map.show ?? []).length && !(map.hide ?? []).length && !map.sent) return { show: true, why: 'first', line };
  if (texts.some((t) => t && looksSensitive(t, found))) return { show: true, why: 'sensitive', line };
  const norm = (v: string) => v.replace(/\s+/g, ' ').trim().toLowerCase();
  const kinds = new Set(m.entries.map((e) => e.kind)), values = new Set(m.entries.map((e) => norm(e.value)));
  if (found.some((s) => !values.has(norm(s.text)) || !kinds.has(s.kind))) return { show: true, why: 'new', line };
  return { show: false, why: '', line };
}
const summaryCap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
