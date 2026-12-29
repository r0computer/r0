// One chat turn: verify enclave -> take credits -> encrypt + stream -> receipt.
import { recordPad } from './padUsage.ts';
import { paceRequest } from './pace.ts';
import { effortOf } from './quick.ts';
import { privateChat, creditsFor, type ChatMessage, type ContentPart } from '../../../attest/src/client.ts';
import { dataUrl, imageRef, imagesNote, type ImageAttachment } from './images.ts';
import { sampleOf, recordSpeed } from './speed.ts';
import type { Receipt } from '../../../attest/src/receipt.ts';
import { bytesToHex, concat } from '../../../attest/src/bytes.ts';
import type { AnswerKey } from '../../../attest/src/e2ee.ts';
import { saveReply, MAX_ONE } from './replies.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { type Config, type Model, ohttp, nCredits, providerName } from './api.ts';
import { activeRelay } from './relayChoice.ts';
import { sealedChat } from '../../../attest/src/sealedChat.ts';
import { chutesChat } from '../../../attest/src/chutesChat.ts';
import { makeReceipt as makeReceiptWith } from '../../../attest/src/makeReceipt.ts';
import { verifyModel, notCheckedWhy, type Verified } from './verify.ts';
import { refusedReason } from '../../../attest/src/modelPolicy.ts';
import { sameModelKey } from './sameModel.ts';
import * as credits from './credits.ts';
import { untilUtcMidnight } from './utcReset.ts';
/** NIGHT-1c: shown instead of "out of credits" while today's free claim waits for an answer from r0. */
/** NIGHT-1h: out of credits after today's free claim was refused for this network address: "get free daily credits"
 *  would only be refused again, so point to what works today. */
export const freeTakenError = (now = new Date()) => `You are out of credits. Today's free credits for your network address were already taken; new ones come at 00:00 UTC (${untilUtcMidnight(now)}). In Credits you can use a code or buy test credits. Nothing was sent.`;
/** FREE-day: the free credits for everyone together are used up today (not this address's share). */
export const freeAllError = (now = new Date()) => `You are out of credits. Today's free credits for everyone are used up; new ones come at 00:00 UTC (${untilUtcMidnight(now)}). In Credits you can use a code or buy test credits. Nothing was sent.`;
export const FREE_WAIT_ERROR = 'Your free credits for today have not arrived yet: r0 could not be reached. Nothing was sent. They are asked for again on their own; try again in a moment.';
import { saveEvidence } from './evidence.ts';
import { recordSend } from './seen.ts';
import { strictMode, strictRefusal } from './strict.ts';
import { pageRefusal, pageSnapshot, worsePage } from './pageWatch.ts';
import { strictReason } from '../../../attest/src/strict.ts';
/** Review 92a: the failover target was only partly verified, so nothing was sent there. */
export const FAILOVER_PARTLY = 'The same model at the other provider is only partly verified, so r0 did not switch to it on its own. Pick that model yourself if you accept the warning';
import { docsMessage } from './docs.ts';
import { docsOf, imagesOf } from './msgDocs.ts';
import { MAX_BODY, TOO_BIG, imagesLeftOut, plainBudget, plainLimitError } from './limits.ts';
import { stallGuard } from './stallGuard.ts';
import { cacheSaltOn, saltTag, saltLine, SALT_RE } from './cacheSalt.ts';
import { dateLine } from '../../../attest/src/dateLine.ts';
import { identityLine } from '../../../attest/src/identityLine.ts';
import { identityHintOn } from './identityHint.ts';
import { matchStocks, keptStockList, stockRule, speaksOfTokenizedStock } from './stockMatch.ts';
import type { Chat, Msg, VerifySnap } from './chats.ts';
import { block as memoryBlock, usable } from './memory.ts';
import { runShielded, shieldedModels } from './shieldTurn.ts';
import { backgroundMark, wasInBackground } from './netError.ts';
import { EchoedTagFilter, withoutEchoedTag } from '../../../attest/src/cacheTag.ts';

const partsOf = (c: string | ContentPart[]): ContentPart[] => (typeof c === 'string' ? [{ type: 'text', text: c }] : c);
/** The request messages. `salt` (item 147, review 149): a per-chat tag at the very start of the first system message
 *  (merged with the persona), so the enclave's shared prompt cache
 *  cannot match another user's request; one leading system message also suits templates that keep only the first.
 *  `now` adds today's date there (U-date), `identity` the model's own name (U-identity-c). */
export function toWire(chat: Chat, salt?: string, images = false, leftOut?: Set<Msg>, now?: Date, identity?: string): ChatMessage[] {
  const out: ChatMessage[] = [];
  // U-memory: the chat's notes go after the persona, in the same (single, first) system message. Never in incognito or
  // disappearing chats, also when a timer was set after the notes were picked.
  const system = [chat.persona?.prompt, usable(chat) ? memoryBlock(chat.memory ?? []) : ''].filter(Boolean).join('\n\n');
  if (system) out.push({ role: 'system', content: system });
  for (const m of chat.messages) {
    if (m.error && !m.content) continue; // U-dropped: what is on screen of an answer that broke off is sent, so "go on" makes sense
    const said = [docsMessage(docsOf(m)), m.content].filter(Boolean).join('\n\n');
    const pics = imagesOf(m);
    if (pics.length && m.role === 'user') {
      // P2: models that read images get the picture as a content part (inside the encrypted body); others are told
      // an image was left out, so the conversation still makes sense after switching models.
      const send = images && !leftOut?.has(m), why = imagesNote(pics.length, images);
      const parts: ContentPart[] = send
        ? [...(said ? [{ type: 'text' as const, text: said }] : []), ...pics.map((i) => ({ type: 'image_url' as const, image_url: { url: dataUrl(i) } }))]
        : [{ type: 'text', text: said ? `${said}\n\n${why}` : why }];
      out.push({ role: 'user', content: send ? parts : (parts[0] as { text: string }).text });
    } else if (said) out.push({ role: m.role, content: said });
  }
  // U-tworow: after a question that got no answer (an error, or Stop before the first word) the next one makes two user
  // messages in a row. Several models refuse that ("roles must alternate"), so what follows each other becomes one.
  for (let i = out.length - 1; i > 0; i--) if (out[i].role === out[i - 1].role) {
    const [x, y] = [out[i - 1].content, out[i].content];
    out.splice(i - 1, 2, { role: out[i].role, content: typeof x === 'string' && typeof y === 'string' ? `${x}\n\n${y}` : [...partsOf(x), ...partsOf(y)] });
  }
  const lead = [salt ? saltLine(salt) : '', now ? dateLine(now) : '', identity ?? ''].filter(Boolean).join('\n\n');
  if (lead) {
    if (out[0]?.role === 'system') out[0] = { role: 'system', content: `${lead}\n\n${out[0].content}` };
    else out.unshift({ role: 'system', content: lead });
  }
  return out;
}

/** The conversation as the user sees it: the request without the cache tag (receipts and proofs record this, so a
 *  shared receipt does not give away the tag that keeps the chat's cache private). */
export function withoutTag(wire: ChatMessage[]): ChatMessage[] {
  const first = wire[0];
  if (first?.role !== 'system' || typeof first.content !== 'string' || !SALT_RE.test(first.content)) return wire;
  const rest = first.content.replace(SALT_RE, '');
  return rest ? [{ ...first, content: rest }, ...wire.slice(1)] : wire.slice(1);
}

/** U-share: what went with the question, signed into the receipt's message list (attest/src/parts.ts USES), so a
 *  shared answer cannot hide it. Documents named "stock X" are keldrin records (K1). */
export function usesOf(chat: Pick<Chat, 'persona' | 'memory' | 'messages' | 'incognito' | 'ttl' | 'expiresAt'>, search?: Msg['search']): string[] {
  const u: string[] = [];
  if (chat.persona?.prompt) u.push('persona');
  if (usable(chat) && memoryBlock(chat.memory ?? [])) u.push('notes');
  const docs = chat.messages.filter((m) => m.role === 'user').flatMap(docsOf);
  if (docs.some((d) => !d.name.startsWith('stock ') && !d.name.startsWith('svag '))) u.push('document');
  if (docs.some((d) => d.name.startsWith('stock ') || d.name.startsWith('svag '))) u.push('record'); // keldrin (K1) and SVAG records
  if (chat.messages.some((m) => m.role === 'user' && imagesOf(m).length)) u.push('image');
  if (search?.queries.length) u.push('search');
  return u;
}

/** The conversation as receipts and proofs record it: text only. An image is recorded by its name, size and SHA-256
 *  (the receipt never holds the picture; the enclave signs the hash of the encrypted body that carried it). */
export function receiptView(wire: ChatMessage[], chat: Pick<Chat, 'messages'>): { role: ChatMessage['role']; content: string }[] {
  const byUrl = new Map(chat.messages.flatMap(imagesOf<ImageAttachment>).map((i) => [dataUrl(i), i]));
  const ref = (url: string) => { const img = byUrl.get(url); return img ? imageRef(img) : '[image]'; };
  return wire.map((m) => typeof m.content === 'string' ? { role: m.role, content: m.content }
    : { role: m.role, content: m.content.map((p) => p.type === 'text' ? p.text : ref(p.image_url.url)).join('\n\n') });
}

/** The tag for a chat: from its own random salt secret (older chats in memory: from their local-only id). */
export function saltFor(chat: Chat): string {
  return saltTag(chat.saltSecret ?? bytesToHex(sha256(new TextEncoder().encode('r0 prompt cache salt fallback v1:' + chat.id))));
}

export interface TurnHooks {
  onVerified(v: Verified): void; onDelta(text: string): void;
  /** Called when the first provider failed before answering and the same open model is tried at another provider. */
  onFailover?(to: Model, reason: string): void;
  /** U-websearch: the record of searches so far. */
  onSearch?(s: NonNullable<Msg['search']>): void;
  /** U-thinking: the model's reasoning so far (it can take long before the first word of the answer). */
  onReasoning?(text: string): void;
  /** S1c: a Shielded turn's placeholder map, before anything is sent (stored with the chat). */
  onShield?(m: import('./shieldTurn.ts').ChatShield): void;
}

/** Why an automatic switch to this (other provider's) verification is refused, or undefined when it may be used. */
export function failoverRefusal(v: { state: string; checks: { id: string; status: string; label?: string }[] }): string | undefined {
  return v.state === 'verified' || v.state === 'demo' ? undefined : `${FAILOVER_PARTLY} (${strictReason(v) ?? v.state}).`;
}

/** U-identity-b: providers whose enclave configuration names the weights (attest/weightsPin.ts). */
export const WEIGHTS_PROVEN = new Set(['near-ai']);

/** The same open weights at another provider, if r0 offers one. */
export function failoverTarget(c: Config, model: Model): Model | undefined {
  if (!model.weights) return undefined;
  const same = c.models.filter((m) => m.id !== model.id && m.provider !== model.provider && sameModelKey(m) === sameModelKey(model) && !refusedReason(m.id));
  // U-identity-b: a provider whose enclave proves which weights it serves (NEAR) comes first, then the rest.
  same.sort((a, b) => Number(WEIGHTS_PROVEN.has(b.provider)) - Number(WEIGHTS_PROVEN.has(a.provider)));
  // U-failprice: one that costs no more is tried first; the exact price is checked before any credit is taken.
  return same.find((m) => m.credits <= model.credits && (m.creditsPer64k ?? 1) <= (model.creditsPer64k ?? 1)) ?? same[0];
}

/** U-failprice: an automatic switch must not cost more than the model the user picked, for this message. */
export function failoverPricier(from: Pick<Model, 'credits' | 'creditsPer64k'>, to: Pick<Model, 'credits' | 'creditsPer64k'>, bodyBytes: number): string | undefined {
  const was = creditsFor(from.credits, bodyBytes, from.creditsPer64k), now = creditsFor(to.credits, bodyBytes, to.creditsPer64k);
  return now > was ? `The same model at the other provider costs ${nCredits(now)} for this message instead of ${was}, so r0 did not switch to it on its own and nothing was sent. Pick that model yourself if you accept the price.` : undefined;
}

/** Prompt-cache scope for sealed providers: the chat's own random secret (older chats: derived from their local-only id). */
export function cacheSecretFor(chat: Chat): string {
  return chat.cacheSecret ?? bytesToHex(sha256(new TextEncoder().encode('r0 prompt cache v1:' + chat.id)));
}

/** Provider-side model id inside the sealed body ("tinfoil/gpt-oss-120b" -> "gpt-oss-120b"). */
export const providerModelId = (id: string) => id.slice(id.indexOf('/') + 1);

/** The check did not run, which is not a failed check (U-unreached). */
export const UNREACHED = 'The enclave could not be checked just now (r0 is busy or could not be reached), so nothing was sent. Check your connection and try again.';

/** The gateway reads an answer for at most 5 minutes; a little longer covers its last steps. */
const SEARCH_SETTLE_MS = 330_000;

export const NO_SEARCH = 'Web search is not available for this model right now, so nothing was sent. Send the message without it, or pick another model.';
export async function runTurn(c: Config, chat: Chat, hooks: TurnHooks, signal?: AbortSignal, search = false): Promise<Msg> {
  // S1c: a Shielded model has no enclave to check; its own path swaps personal data on this device first.
  const sm = shieldedModels(c).find((m) => m.id === chat.model);
  if (sm) return search ? { role: 'assistant', content: '', at: new Date().toISOString(), model: sm.id, error: NO_SEARCH } : runShielded(c, chat, sm, hooks, signal);
  const model = c.models.find((m) => m.id === chat.model) ?? c.models[0];
  if (!model || refusedReason(model.id)) return { role: 'assistant', content: '', at: new Date().toISOString(), error: 'This model is not offered: r0 only sends to open models in attested enclaves.' };
  if (search && !model.webSearch) return { role: 'assistant', content: '', at: new Date().toISOString(), model: model.id, error: NO_SEARCH };
  const first = await attempt(c, chat, model, hooks, signal, false, true, search);
  // A message with web search stays with a provider that has it: without it the answer would not be what was asked for.
  const alt = first.retry && !search ? failoverTarget(c, model) : undefined;
  if (!alt || signal?.aborted) return first.msg;
  hooks.onFailover?.(alt, first.retry!);
  const second = await attempt(c, chat, alt, hooks, signal, true, true, false, model);
  return { ...second.msg, failover: { from: model.id, fromProvider: model.provider, reason: first.retry! } };
}

/** The result, or undefined as soon as the user presses Stop (the work itself goes on). */
export function unlessStopped<T>(p: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  if (!signal) return p;
  if (signal.aborted) { p.catch(() => {}); return Promise.resolve(undefined); }
  return new Promise((ok, no) => { const stop = () => ok(undefined); signal.addEventListener('abort', stop, { once: true }); p.then(ok, no).finally(() => signal.removeEventListener('abort', stop)); });
}

/** One try at one provider. `retry` says why another provider may be tried: only failures before any answer text. */
async function attempt(c: Config, chat: Chat, model: Model, hooks: TurnHooks, signal?: AbortSignal, failover = false, instanceRetry = true, search = false, from?: Model): Promise<{ msg: Msg; retry?: string }> {
  const strict = strictMode();
  const page = pageSnapshot();
  // Item 112: something outside r0 changed this page, so it may be read there; strict mode sends nothing.
  const pageNo = strict ? pageRefusal() : undefined;
  if (pageNo) return { msg: { role: 'assistant', content: '', at: new Date().toISOString(), model: model.id, page, error: pageNo } };
  const stoppedEarly = () => ({ msg: { role: 'assistant' as const, content: '', at: new Date().toISOString(), model: model.id, page, stopped: true } });
  const v = await unlessStopped(verifyModel(c, model.id, strict), signal); // strict: a fresh check with a new nonce for every message
  if (!v) return stoppedEarly(); // U-stop: the check goes on for next time, the message is not sent
  hooks.onVerified(v);
  const snap: VerifySnap = {
    state: v.state, summary: v.summary, measurement: v.identity?.measurement, verifiedAt: v.verifiedAt, provider: v.provider,
    checks: v.checks.map((c) => ({ id: c.id, status: c.status, label: c.label, detail: c.detail?.slice(0, 200) })),
    gpuCount: v.identity?.gpuCount, teeType: v.identity?.teeType, nonce: v.nonce, ...(v.unreached ? { unreached: true } : {}),
    ...(model.e2ee === 'ehbp' && v.identity?.e2eeKem ? { kem: v.identity.e2eeKem } : {}),
  };
  // U-speed2: short thinking by default where it measured faster, unless this question asked to think longer.
  const lastUser = [...chat.messages].reverse().find((m) => m.role === 'user');
  const think = effortOf(model, { longer: !!lastUser?.longer });
  const base: Msg = { role: 'assistant', content: '', at: new Date().toISOString(), model: model.id, verify: snap, page, ...(search ? { search: { queries: [], sources: [] } } : {}), ...(think.auto ? { quickAuto: true } : {}) };
  if (v.state === 'failed' || !v.identity?.e2eeKey) return { msg: { ...base, error: v.unreached ? (notCheckedWhy(v) ? `${notCheckedWhy(v)}. Nothing was sent.` : UNREACHED) : 'Enclave verification failed, so nothing was sent. Open the badge for details.' }, retry: v.unreached ? 'its enclave could not be checked' : 'its enclave did not verify' };
  // Review 80a: the key log is served by the same gateway as the relay key. If it could not be loaded, the key this
  // device was given cannot be checked, and a gateway that wanted to tag one user could simply fail the log: stop.
  if (keyLogUnchecked(v)) return { msg: { ...base, error: KEYLOG_UNCHECKED } };
  const refusal = strict ? strictRefusal(v) : undefined;
  // Review 92a: an automatic switch is not the user's choice, so the other provider must pass every check (demo
  // enclaves stay labelled as demo). A partly verified one (for example below r0's hardware advisory floor) is used
  // only when the user picks it.
  const notAuto = !refusal && failover ? failoverRefusal(v) : undefined;
  if (notAuto) return { msg: { ...base, error: notAuto } };
  if (refusal) return { msg: { ...base, error: refusal }, retry: 'its enclave did not pass every check' };
  // Review 149: every provider gets the tag; sealed providers also get user_cache_secret (an independent secret).
  const leftOut = model.images ? imagesLeftOut(chat.messages, plainBudget(model.e2ee)) : undefined;
  if (leftOut?.size) base.imagesLeft = [...leftOut].reduce((n, m) => n + imagesOf(m).length, 0);
  // K1-chat: the question names a tokenized stock and no keldrin record for it is attached: the model must not guess.
  const named = lastUser ? matchStocks(lastUser.content ?? '', keptStockList()) : [];
  const asked = named.filter((h) => !docsOf(lastUser!).some((d) => d.name === `stock ${h.symbol}`));
  // KELD-fix: a tokenized stock that is not on the list at all ("is tokenized SpaceX on base real?") gets the same rule.
  const unlisted = !!lastUser && !named.length && !docsOf(lastUser).some((d) => d.name.startsWith('stock ')) && speaksOfTokenizedStock(lastUser.content ?? '');
  const lead = [identityHintOn() ? identityLine({ name: model.name, weights: model.weights, provider: providerName(c, model.provider) }) : '', stockRule(asked, unlisted) ?? ''].filter(Boolean).join('\n\n');
  const wire = toWire(chat, cacheSaltOn() ? saltFor(chat) : undefined, !!model.images, leftOut, new Date(), lead || undefined);
  // U-memory: the notes in this request, kept with the answer for its check panel
  const mem = usable(chat) && chat.memory?.length ? { memory: chat.memory.map((x) => x.text) } : {};
  let taken: string[] = [], purse: credits.Purse = credits.verified;
  let text = '', reasoning = '';
  // SALT-echo: an answer that starts by repeating the chat tag line is shown and kept without it; the receipt covers the raw text
  const echo = new EchoedTagFilter(); let shown = '';
  const kept: { parts: Uint8Array[]; n: number; key?: AnswerKey } = { parts: [], n: 0 };
  let fin: any, cut = false;
  const t0 = backgroundMark(); let tFirst: number | undefined, tEnd = 0; // U1: speed as seen on this device
  // U-searchrefund: the message and the web search are two payments. An answer that started has spent the first; the
  // second is spent only if a search ran, which the gateway learns when the provider's answer ends (up to 5 minutes,
  // also after Stop), so it is asked until then.
  const settle = async (e: any) => {
    const w = search ? model.webSearch! : 0, quiet = !!chat.incognito;
    const r = await purse.afterFailure(c, w ? taken.slice(0, -w) : taken, e, model.id, quiet);
    if (!w || !taken.length) return;
    if (r === 'back') await purse.afterFailure(c, taken.slice(-w), e, model.id, quiet, undefined, true);
    else if (!base.search?.queries.some((q) => q.ok)) await purse.afterFailure(c, taken.slice(-w), r === 'later' ? e : {}, model.id, quiet, Date.now() + SEARCH_SETTLE_MS, true);
  };
  const credit = async (n: number) => {
    if (signal?.aborted) throw Object.assign(new Error('stopped'), { notSent: true });
    if (n > MAX_BODY) throw Object.assign(new Error(TOO_BIG), { status: 413 }); // before any credit is taken
    const pricier = from ? failoverPricier(from, model, n) : undefined;
    if (pricier) throw Object.assign(new Error(pricier), { notSent: true, code: 'failover-pricier' });
    const need = creditsFor(model.credits, n, model.creditsPer64k) + (search ? model.webSearch! : 0);
    purse = await credits.purseFor(c, need); // MAIN2-c: one pocket per message (free and test credits first)
    return (taken = await purse.take(c, need, model.id, !!chat.incognito));
  };
  try {
    const key = v.identity.e2eeKey;
    // SA-netdrop: a connection that went silent (often a phone changing networks) ends with a plain sentence
    const stream = stallGuard((sig) => model.e2ee === 'chutes-v1'
      ? chutesChat(ohttp(c), { model: model.id, instanceId: v.identity!.instanceId ?? '', e2eeKey: key, messages: wire, maxTokens: model.maxOutput, signal: sig, credits: credit, continuousUsage: true })
      : model.e2ee === 'ehbp'
      ? sealedChat(ohttp(c), { model: model.id, providerModel: providerModelId(model.id), cacheSecret: cacheSecretFor(chat), e2eeKey: key, kem: v.identity!.e2eeKem ?? 'xwing', host: v.identity!.host ?? '', messages: wire, maxTokens: model.maxOutput, signal: sig, credits: credit, search, effort: think.effort })
      : privateChat(ohttp(c), { model: model.id, e2eeKey: key, messages: wire, maxTokens: model.maxOutput, signal: sig, credits: credit, pace: paceRequest(), effort: think.effort,
        // U-share-proof-b: the reply bytes as hashed and the key that opens only them, so a share can prove the words.
        ...(chat.incognito ? {} : { tap: { wire: (b: Uint8Array) => { if ((kept.n += b.length) <= KEEP_MAX) kept.parts.push(b.slice()); }, key: (k: AnswerKey | undefined) => { kept.key = k; } } }) }), signal);
    for await (const ev of stream) {
      if (ev.delta) { tFirst ??= performance.now(); text += ev.delta; shown += echo.push(ev.delta); if (shown) hooks.onDelta(shown); }
      if (ev.reasoning) { reasoning += ev.reasoning; hooks.onReasoning?.(reasoning); }
      const s = (ev as { search?: Msg['search'] }).search;
      if (s && (s.queries.length !== base.search?.queries.length || s.sources.length !== base.search.sources.length)) { base.search = s; hooks.onSearch?.(s); }
      if (ev.raw?.choices?.[0]?.finish_reason === 'length') cut = true;
      if (ev.finish) fin = ev.finish;
    }
    tEnd = performance.now();
    base.page = worsePage(page, pageSnapshot()); // review 113: changes while the answer was shown count too
  } catch (e: any) {
    base.page = worsePage(page, pageSnapshot());
    // U-stop: also after Stop, because a request that never reached r0 must not cost its credits.
    const settled = settle(text || reasoning || base.search?.queries.length ? { started: true } : e);
    if (signal?.aborted) { await settled.catch(() => {}); return { msg: { ...base, ...mem, content: withoutEchoedTag(text), ...(reasoning ? { reasoning } : {}), stopped: true } }; }
    await settled;
    // P6c: the provider moved the checked instance away before anything was sent; check the model again (a new
    // instance and key) and try once more.
    if (e.code === 'chutes-instance-gone' && instanceRetry && !text) { await verifyModel(c, model.id, true); return attempt(c, chat, model, hooks, signal, failover, false, search, from); }
    // NIGHT-1c: today's free claim got no answer yet (no connection): say that, not "out of credits".
    const freeWaiting = e.code === 'no-credits' && !search && await credits.freeOpen().catch(() => false);
    const background = wasInBackground(t0);
    const msg = e.code === 'no-credits' ? search ? `This message needs at least ${model.credits + model.webSearch!} credits with web search, and you have fewer. Nothing was sent.` : freeWaiting ? FREE_WAIT_ERROR : credits.freeRefusedToday() ? (credits.freeRefusedKind() === 'all' ? freeAllError() : freeTakenError()) : 'You are out of credits. Get free daily credits or buy more in Credits.' : plainLimitError(String(e.message ?? e), e.status, model, { started: !!(text || reasoning), background });
    // Provider trouble (5xx, network) before any text: another provider with the same model may answer.
    // NIGHT-1k: not when the page was in the background: the phone closed the connection, the provider was fine.
    const providerDown = !text && !(background && e.status === undefined) && e.code !== 'no-credits' && e.code !== 'failover-pricier' && (e.status === undefined || e.status >= 500);
    return { msg: { ...base, ...(text ? mem : {}), content: withoutEchoedTag(text), ...(reasoning ? { reasoning } : {}), error: msg }, retry: providerDown ? 'it was unavailable' : undefined };
  }
  // The model chose not to search, or the search failed: r0 made those credits good again, and they are taken back.
  if (search) void settle({ started: true }).catch(() => {});
  const answer: Msg = { ...base, ...mem, content: withoutEchoedTag(text), ...(reasoning ? { reasoning } : {}), ...(cut ? { cut } : {}), at: new Date().toISOString() };
  if (signal?.aborted) return { msg: { ...answer, stopped: true } }; // cut short by the user: no receipt for a partial answer
  if (fin) answer.receipt = await makeReceipt(c, v, receiptView(withoutTag(wire), chat), text, fin, reasoning || undefined, usesOf(chat, base.search)).catch(() => undefined);
  if (answer.receipt?.core.enclaveSig && kept.key && kept.n <= KEEP_MAX && fin) void saveReply(answer.receipt.receiptHash, fin.responseHash, concat(...kept.parts), kept.key).catch(() => {});
  if (fin?.relay) answer.relay = { ...fin.relay, via: activeRelay(c) }; // PHALA-relay: the panel says which relay carried it
  if (fin?.counted) answer.counted = true;
  if (v.evidence && !chat.incognito) await saveEvidence(v.evidence).catch(() => {});
  // Not awaited: the answer must not wait on the device's "last chat" record (it takes a lock shared with other tabs).
  void recordSend(model.id, v, !!chat.incognito).catch(() => {});
  void recordPad(fin?.relay?.padBytes, !!chat.incognito).catch(() => {});
  const sp = fin && !chat.incognito ? sampleOf(t0, tFirst, tEnd, text) : undefined;
  if (sp) void recordSpeed(model.id, sp).catch(() => {});
  return { msg: answer };
}

export const KEYLOG_UNCHECKED = "r0's public key log could not be loaded, so the relay key this device was given could not be checked; nothing was sent. Try again in a moment.";
/** True when this verification has no accepted key log head although a key log check ran (review 80a). */
export function keyLogUnchecked(v: { checks: { id: string; status: string }[]; keyLogHead?: unknown }): boolean {
  const kl = v.checks.find((x) => x.id === 'keylog');
  return !!kl && kl.status !== 'pass' && !v.keyLogHead;
}

/** Raw reply bytes kept at most (deflate makes the hex ciphertext about half; MAX_ONE is the compressed limit). */
const KEEP_MAX = MAX_ONE * 2;

function makeReceipt(c: Config, v: Verified, wire: { role: ChatMessage['role']; content: string }[], answer: string, fin: { chatId?: string; requestHash: string; responseHash: string }, reasoning?: string, uses?: string[]): Promise<Receipt | undefined> {
  return makeReceiptWith(ohttp(c), v, wire, answer, fin, reasoning, uses);
}
