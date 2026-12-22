// Review 97e: one strict reader for chats that arrive from outside this browser's own vault (a backup file, an older
// readable export, a synced record). A file anyone could have written, or a record from a device running an older app,
// must not plant state the app does not expect: wrong types, dates far in the future (a chat that always sorts first
// and is never "older"), a disappearing chat without a valid end time (it would never be swept), or attestation
// results this browser never saw presented as its own.
import { validImage } from './images.ts';
import type { Chat, ChatIndexItem, Msg, Ttl } from './chats.ts';

const DAY = 86_400_000;
export const MAX_MESSAGES = 20_000;
const TTLS = new Set(['1h', '1d', '1w']);
const STATUS = new Set(['pass', 'fail', 'warn', 'skip']);

const isStr = (x: unknown, max = 1e7): x is string => typeof x === 'string' && x.length <= max;
const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);
/** A real ISO-like date no later than one day after now (clocks differ a little between devices). */
export const okDate = (x: unknown, now: number): x is string => isStr(x, 40) && Number.isFinite(Date.parse(x)) && Date.parse(x) <= now + DAY;

/** Copies only the listed optional fields that have the right type. */
function pickTyped<T extends Record<string, any>>(src: Record<string, any>, spec: Record<string, (v: any) => boolean>): Partial<T> {
  const out: Record<string, any> = {};
  for (const [k, ok] of Object.entries(spec)) if (src[k] !== undefined && ok(src[k])) out[k] = src[k];
  return out as Partial<T>;
}

function cleanVerify(v: any): Msg['verify'] | undefined {
  if (!isObj(v) || !isStr(v.state, 40) || !isStr(v.summary, 4000) || !isStr(v.provider, 200) || !isStr(v.verifiedAt, 40)) return undefined;
  const checks = Array.isArray(v.checks) ? v.checks.filter((c: any) => isObj(c) && isStr(c.id, 100) && STATUS.has(c.status) && (c.label === undefined || isStr(c.label, 1000)) && (c.detail === undefined || isStr(c.detail, 20000))) : undefined;
  return {
    state: v.state, summary: v.summary, provider: v.provider, verifiedAt: v.verifiedAt,
    ...(checks ? { checks } : {}),
    ...pickTyped(v, { measurement: (x) => isStr(x, 400), gpuCount: Number.isSafeInteger, teeType: (x) => isStr(x, 200), nonce: (x) => isStr(x, 200), kem: (x) => x === 'xwing' || x === 'x25519', unreached: (x) => x === true }),
  } as Msg['verify'];
}

const isDoc = (x: unknown): boolean => isObj(x) && isStr(x.name, 1000) && isStr(x.text) && Number.isSafeInteger(x.chars) && (x.pages === undefined || Number.isSafeInteger(x.pages)) && (x.truncated === undefined || typeof x.truncated === 'boolean');

function cleanMsg(m: any, now: number, depth = 0): Msg | undefined {
  if (!isObj(m) || (m.role !== 'user' && m.role !== 'assistant') || !isStr(m.content) || !okDate(m.at, now)) return undefined;
  const out: Msg = { role: m.role, content: m.content, at: m.at, ...pickTyped<Msg>(m, {
    model: (x) => isStr(x, 200), error: (x) => isStr(x, 4000), reasoning: (x) => isStr(x), stopped: (x) => typeof x === 'boolean', cut: (x) => typeof x === 'boolean', imagesLeft: (x) => Number.isSafeInteger(x) && x > 0,
    doc: isDoc,
    docs: (x) => isDoc(m.doc) && Array.isArray(x) && x.length > 0 && x.length <= 20 && x.every(isDoc),
    image: validImage,
    images: (x) => validImage(m.image) && Array.isArray(x) && x.length > 0 && x.length <= 20 && x.every(validImage),
    receipt: (x) => isObj(x) && isObj(x.core) && isStr(x.receiptHash, 100) && isObj(x.r0) && isStr(x.r0.signer, 100) && isStr(x.r0.signature, 400),
    relay: (x) => isObj(x) && Number.isSafeInteger(x.requestBytes) && Number.isSafeInteger(x.responseBytes) && Number.isFinite(x.ms) && Array.isArray(x.pieces) && x.pieces.every((p: any) => isObj(p) && Number.isSafeInteger(p.size) && Number.isSafeInteger(p.count)),
    search: (x) => isObj(x) && Array.isArray(x.queries) && x.queries.length <= 50 && x.queries.every((q: any) => isObj(q) && isStr(q.asked, 10_000) && (q.sent === undefined || isStr(q.sent, 10_000)) && typeof q.ok === 'boolean' && (q.cut === undefined || typeof q.cut === 'boolean')) && (x.more === undefined || Number.isSafeInteger(x.more) && x.more > 0) && Array.isArray(x.sources) && x.sources.length <= 100 && x.sources.every((q: any) => isObj(q) && isStr(q.url, 4000) && /^https?:\/\//i.test(q.url) && isStr(q.title, 1000)),
    failover: (x) => isObj(x) && isStr(x.from, 200) && isStr(x.fromProvider, 200) && isStr(x.reason, 1000),
    restored: (x) => isObj(x) && okDate(x.at, now) && ['backup', 'export', 'chatgpt', 'claude'].includes(x.kind),
    memory: (x) => Array.isArray(x) && x.length <= 20 && x.every((t: unknown) => isStr(t, 2000)),
    shielded: (x) => x === true,
    page: (x) => isObj(x) && Number.isSafeInteger(x.changes) && x.changes >= 0 && typeof x.watched === 'boolean' && (x.first === undefined || isStr(x.first, 300)),
  }) };
  const verify = cleanVerify(m.verify);
  if (verify) out.verify = verify;
  if (m.alt !== undefined && depth === 0) { const alt = cleanMsg(m.alt, now, 1); if (alt) out.alt = alt; }
  return out;
}

/** A chat from outside the vault, or undefined when it is not a well-formed chat. With `restored`, every answer is
 *  marked as coming from a file (its checks were run by the browser that made the file, not by this one). */
export function cleanChat(c: any, now = Date.now(), restored?: { kind: 'backup' | 'export'; at: string }): Chat | undefined {
  if (!isObj(c) || !isStr(c.id, 64) || !/^[0-9a-f]{1,64}$/.test(c.id) || !okDate(c.updatedAt, now)) return undefined;
  const ttl: Ttl = c.ttl === undefined || c.ttl === null ? null : TTLS.has(c.ttl) ? c.ttl : (undefined as any);
  if (ttl === undefined) return undefined;
  const expiresAt = c.expiresAt;
  if (ttl && !(isStr(expiresAt, 40) && Number.isFinite(Date.parse(expiresAt)))) return undefined; // would never be swept
  if (!ttl && expiresAt !== undefined) return undefined;
  if (!Array.isArray(c.messages) || c.messages.length > MAX_MESSAGES) return undefined;
  const messages: Msg[] = [];
  for (const m of c.messages) {
    const x = cleanMsg(m, now);
    if (!x) return undefined;
    if (restored) for (const y of [x, x.alt]) if (y && !y.restored && (y.verify || y.receipt)) y.restored = restored;
    messages.push(x);
  }
  return {
    id: c.id, title: isStr(c.title, 1000) ? c.title : 'Chat', model: isStr(c.model, 200) ? c.model : '',
    createdAt: okDate(c.createdAt, now) ? c.createdAt : c.updatedAt, updatedAt: c.updatedAt, ttl, ...(ttl ? { expiresAt } : {}), messages,
    ...pickTyped<Chat>(c, {
      persona: (x) => isObj(x) && isStr(x.id, 100) && isStr(x.name, 200) && isStr(x.prompt, 100_000),
      memory: (x) => Array.isArray(x) && x.length <= 20 && x.every((m: any) => isObj(m) && isStr(m.id, 40) && isStr(m.text, 2000)),
      memoryOff: (x) => x === true,
      cacheSecret: (x) => isStr(x, 64) && /^[0-9a-f]{64}$/.test(x),
      saltSecret: (x) => isStr(x, 64) && /^[0-9a-f]{64}$/.test(x),
      shield: (x) => isObj(x) && Array.isArray(x.entries) && x.entries.length <= 5000 && x.entries.every((e: any) => isObj(e) && isStr(e.token, 24) && /^\[[A-Z_]+_\d{1,4}\]$/.test(e.token) && isStr(e.kind, 20) && isStr(e.value, 2000))
        && (x.show === undefined || (Array.isArray(x.show) && x.show.length <= 500 && x.show.every((t: unknown) => isStr(t, 2000))))
        && (x.hide === undefined || (Array.isArray(x.hide) && x.hide.length <= 500 && x.hide.every((t: unknown) => isStr(t, 200))))
        && (x.sent === undefined || x.sent === true),
    }),
  };
}

/** An index entry from a backup (only pin and folder are used from it). */
export function cleanIndexItem(i: any, now = Date.now()): ChatIndexItem | undefined {
  if (!isObj(i) || !isStr(i.id, 64) || !/^[0-9a-f]{1,64}$/.test(i.id) || !okDate(i.updatedAt, now)) return undefined;
  return { id: i.id, title: isStr(i.title, 1000) ? i.title : 'Chat', updatedAt: i.updatedAt, ttl: TTLS.has(i.ttl) ? i.ttl : null,
    ...pickTyped<ChatIndexItem>(i, { pinned: (x) => x === true, folder: (x) => isStr(x, 100), expiresAt: (x) => isStr(x, 40) && Number.isFinite(Date.parse(x)) }) };
}
