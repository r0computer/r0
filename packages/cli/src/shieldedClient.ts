// S1-dev: Shielded models for programs (the SDK, `r0 serve` and r0 code). Verified stays the default: a Shielded model
// is used only when a program names it ("shielded/..."), and only with an invite code. The model's provider reads what
// is sent, so before anything leaves this computer, personal data is swapped for placeholders here (the app's own
// swap, lib/shield.ts) and put back in the answer here. Paid with program tickets (blind, from the invite code; r0
// cannot link a message to the code). Never called verified or end-to-end: answers say "Shielded: the model's provider
// reads this" and carry no receipt.
import { findPersonal, shield, unshield, unshieldStream, emptyMap, loadShieldWords, type ShieldMap, type ShieldKind } from '../../app/src/lib/shield.ts';
import { shieldedChat, shieldedTickets } from '../../attest/src/shieldedChat.ts';
import { prepareToken, issuerKeyId, PROGRAM_TICKET_ORIGIN } from '../../attest/src/credits.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';
import { config, relayOpts, verifyKeyLog, type Options } from './sdk.ts';
import type { TokenPool } from './agent.ts';

declare const __R0_BROWSER__: boolean | undefined; // set by scripts/bundle-node.mjs --browser
export const SHIELDED_PREFIX = 'shielded/';
/** The label every Shielded answer carries. */
export const SHIELDED_LABEL = "Shielded: the model's provider reads this";
export const PIECE = 64 * 1024;
/** tickets claimed at once (the default limit is 20 a day per code; unspent ones stay in the tickets file) */
const BATCH = 5;

export interface ShieldedSetup { invite: string; pool: TokenPool }

/** What is swapped and what is not, in plain words (docs and r0 code say the same). */
export const NOT_SWAPPED = 'Swapped before sending: e-mail addresses, phone numbers, card and account numbers, keys and seed phrases, and names, companies, addresses and dates of birth that follow words like "my name is", "Dear" or "address:". Not swapped: names without such a word, identifiers in code (function, variable and file names), and anything that does not look personal.';

type Msg = { role: string; content?: unknown; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]; tool_call_id?: string };

/** Swaps personal data in every text a request carries (messages, earlier tool calls, tool results). One map per
 *  request: the same value gets the same placeholder everywhere. */
export function shieldRequest(messages: Msg[]): { messages: Msg[]; map: ShieldMap; swapped: Partial<Record<ShieldKind, number>> } {
  let map = emptyMap();
  const swapped: Partial<Record<ShieldKind, number>> = {};
  const one = (t: string) => {
    const spans = findPersonal(t, { known: map.entries.map((e) => ({ kind: e.kind, value: e.value })) });
    for (const s of spans) swapped[s.kind] = (swapped[s.kind] ?? 0) + 1;
    const r = shield(t, spans, map); map = r.map; return r.text;
  };
  const out = messages.map((m) => ({
    ...m,
    ...(typeof m.content === 'string' ? { content: one(m.content) } : {}),
    ...(m.tool_calls ? { tool_calls: m.tool_calls.map((c) => ({ ...c, function: { name: c.function.name, arguments: one(c.function.arguments) } })) } : {}),
  }));
  return { messages: out, map, swapped };
}

/** Program tickets from the pool; claims a batch with the invite code when too few are left. The ticket key must be the
 *  newest one in r0's public key log (a key made for one program would link its messages). */
export function programTickets(o: Options & ShieldedSetup) {
  let claiming: Promise<void> | undefined;
  async function claim(n: number) {
    const cfg: any = await config(o);
    const key = cfg?.shielded?.programs?.ticketKey;
    if (typeof key !== 'string' || !key) throw Object.assign(new Error('Shielded models are not open to programs right now. Verified models are not affected.'), { program: 'closed' });
    const kl = await verifyKeyLog({ ...o, config: cfg, extraUses: [{ kind: 'shielded-program-ticket-key', value: key, label: 'Shielded program ticket key', required: true, newest: { level: 'fail', graceMs: 24 * 3600_000 } }] });
    if (!kl.ok) throw new Error("nothing was sent: the key that signs Shielded program tickets did not pass the check against r0's public key log");
    const pend = await Promise.all(Array.from({ length: Math.max(n, BATCH) }, () => prepareToken(b64urlDecode(key), PROGRAM_TICKET_ORIGIN)));
    const r = await shieldedTickets(relayOpts(o, cfg), o.invite, pend.map((p) => b64url(p.request)), true);
    if (r.status !== 200) throw Object.assign(new Error(String(r.json?.error ?? `invite code refused (${r.status})`)), { status: r.status, ...(r.json?.invite ? { invite: r.json.invite } : {}), ...(r.json?.program ? { program: r.json.program } : {}) });
    o.pool.add(await Promise.all(pend.map((p, i) => p.finalize(b64urlDecode(r.json.responses[i])))));
  }
  const keyId = async () => { const c: any = await config(o); const k = c?.shielded?.programs?.ticketKey; return typeof k === 'string' && k ? issuerKeyId(k) : undefined; };
  return {
    async take(bodyBytes: number): Promise<string[]> {
      const n = Math.max(1, Math.ceil(bodyBytes / PIECE)), id = await keyId();
      const t = id ? o.pool.take(n, id) : undefined;
      if (t) return t;
      claiming ??= claim(n).finally(() => { claiming = undefined; });
      await claiming;
      const again = o.pool.take(n, await keyId());
      if (!again) throw new Error(`this request needs ${n} Shielded ticket${n === 1 ? '' : 's'} and the invite code gave too few`);
      return again;
    },
    /** tickets of a request that was refused before it was used */
    back(t: string[]) { o.pool.add(t); },
  };
}

export interface ShieldedResult { answer: string; reasoning: string; toolCalls: { id: string; type: 'function'; function: { name: string; arguments: string } }[]; finish: string; swapped: Partial<Record<ShieldKind, number>> }

/** One Shielded request. Refuses what cannot be swapped or is not offered (images, settings the route does not take)
 *  instead of sending it. */
export async function shieldedCompletion(o: Options & ShieldedSetup & { tickets: ReturnType<typeof programTickets> }, p: { model: string; messages: Msg[]; maxTokens?: number; tools?: unknown[]; toolChoice?: string; onDelta?: (t: string) => void; onReasoning?: (t: string) => void; onToolCalls?: (d: unknown[]) => void; signal?: AbortSignal }): Promise<ShieldedResult> {
  const cfg: any = await config(o);
  const sh = cfg?.shielded;
  if (!sh?.programs) throw Object.assign(new Error('Shielded models are not open to programs right now. Verified models are not affected.'), { status: 503 });
  const m = (sh.models ?? []).find((x: any) => x.id === p.model);
  if (!m) throw Object.assign(new Error(`${p.model} is not a listed Shielded model`), { status: 404 });
  if (p.tools && !(sh.programs.tools ?? []).includes(p.model)) throw Object.assign(new Error(`${m.name} does not take tools in Shielded mode`), { status: 400 });
  for (const x of p.messages) if (x.content !== undefined && x.content !== null && typeof x.content !== 'string') throw Object.assign(new Error('Shielded models take text only here: images and other parts cannot be swapped on this computer, so they are not sent'), { status: 400 });
  // REVIEW-B: names without a cue, as in the app (word lists, loaded once). Not in the SDK's web file, which stays small.
  if (!(typeof __R0_BROWSER__ !== 'undefined' && __R0_BROWSER__)) await loadShieldWords();
  const { messages, map, swapped } = shieldRequest(p.messages);
  const answer = unshieldStream(map), think = unshieldStream(map);
  const calls: { id: string; name: string; args: string }[] = [];
  let text = '', reasoning = '', finish = 'stop';
  let used: string[] = [];
  try {
    for await (const ev of shieldedChat(relayOpts(o, cfg), { model: p.model, messages, maxTokens: p.maxTokens, credits: async () => [], program: async (n) => (used = await o.tickets.take(n)), ...(p.tools ? { tools: p.tools, toolChoice: p.toolChoice } : {}), signal: p.signal })) {
      if (ev.reasoning) { const t = think.push(ev.reasoning); if (t) { reasoning += t; p.onReasoning?.(t); } }
      if (ev.delta) { const t = answer.push(ev.delta); if (t) { text += t; p.onDelta?.(t); } }
      if (ev.toolCalls) for (const d of ev.toolCalls) {
        const c = (calls[d.index] ??= { id: '', name: '', args: '' });
        if (d.id) c.id = d.id; if (d.function?.name) c.name += d.function.name; if (d.function?.arguments) c.args += d.function.arguments;
      }
      if (ev.finish) finish = ev.finish.reason;
    }
  } catch (e: any) {
    // refused before the provider was asked, or the provider failed before answering: the tickets were not used
    if (used.length && [400, 402, 404, 413, 502, 503].includes(e?.status) && e?.program !== 'refused') o.tickets.back(used); // the gateway gives them back on a provider failure too
    throw e;
  }
  const rest = answer.end(); if (rest) { text += rest; p.onDelta?.(rest); }
  const rr = think.end(); if (rr) { reasoning += rr; p.onReasoning?.(rr); }
  // Tool calls are put back together first, then the values go back in: a placeholder split over two pieces is whole here.
  const toolCalls = calls.filter(Boolean).map((c, i) => ({ id: c.id || `call_${i}`, type: 'function' as const, function: { name: c.name, arguments: unshield(c.args, map) } }));
  if (toolCalls.length) p.onToolCalls?.(toolCalls.map((c, index) => ({ index, ...c })));
  return { answer: text, reasoning, toolCalls, finish: toolCalls.length ? 'tool_calls' : finish === 'length' ? 'length' : 'stop', swapped };
}
