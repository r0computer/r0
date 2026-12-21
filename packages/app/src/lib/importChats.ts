// U-import: reads the data export of ChatGPT or Claude (.zip, or the conversations.json inside it) on this device and
// turns it into r0 chats for the encrypted vault. Nothing is uploaded. Only the text people see is taken: no hidden
// messages, tool calls or reasoning; pictures are named but not included. Each answer says where it came from.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, randomBytes } from '../../../attest/src/bytes.ts';
import { cleanChat } from './chatSchema.ts';
import type { Chat, Msg } from './chats.ts';

export type Source = 'chatgpt' | 'claude';
export const SOURCE_NAME: Record<Source, string> = { chatgpt: 'ChatGPT', claude: 'Claude' };
export interface Found { source: Source; chats: Chat[]; /** no text in them, or not readable */ skipped: number }
/** Largest unpacked chat file. A small zip can unpack to gigabytes: reading stops here. */
export const MAX_UNPACKED = 300_000_000;
const MAX_DOC = 120_000; // as for attached documents (lib/docs.ts)
const NOT_EXPORT = 'This is not a data export from ChatGPT or Claude. Choose the .zip they sent you, or the conversations.json inside it.';
const DAMAGED = 'This .zip file is damaged or was not downloaded completely.';

const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);
const str = (x: unknown): string => (typeof x === 'string' ? x : '');

// ---- the file ----
async function bytesOf(b: Blob, from: number, to: number): Promise<DataView> { return new DataView(await b.slice(from, to).arrayBuffer()); }
/** The conversation files in a zip. Reads only the directory and those files, so a large export with pictures is fine. */
async function* conversationFiles(f: Blob): AsyncGenerator<string> {
  const tailAt = Math.max(0, f.size - 65_557), tail = await bytesOf(f, tailAt, f.size);
  let end = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error(DAMAGED);
  const dirSize = tail.getUint32(end + 12, true), dirAt = tail.getUint32(end + 16, true);
  if (dirAt === 0xffffffff || dirSize === 0xffffffff) throw new Error('This .zip file is too large to read here. Unpack it and choose the conversations.json inside it.');
  const dir = await bytesOf(f, dirAt, dirAt + dirSize);
  const files: { name: string; at: number; size: number; method: number; flags: number }[] = [];
  for (let p = 0; p + 46 <= dir.byteLength;) {
    if (dir.getUint32(p, true) !== 0x02014b50) throw new Error(DAMAGED);
    const n = dir.getUint16(p + 28, true);
    if (p + 46 + n > dir.byteLength) throw new Error(DAMAGED);
    const name = new TextDecoder().decode(new Uint8Array(dir.buffer, p + 46, n));
    if (/(^|[\\/])conversations(-\d+)?\.json$/i.test(name)) files.push({ name, flags: dir.getUint16(p + 8, true), method: dir.getUint16(p + 10, true), size: dir.getUint32(p + 20, true), at: dir.getUint32(p + 42, true) });
    p += 46 + n + dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true);
  }
  if (!files.length) throw new Error(NOT_EXPORT);
  let left = MAX_UNPACKED;
  for (const e of files.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.flags & 1) throw new Error('This .zip file is password-protected. Unpack it and choose the conversations.json inside it.');
    if (e.method !== 0 && e.method !== 8) throw new Error('This .zip file uses a compression this app cannot read. Unpack it and choose the conversations.json inside it.');
    const h = await bytesOf(f, e.at, e.at + 30);
    if (h.byteLength < 30 || h.getUint32(0, true) !== 0x04034b50) throw new Error(DAMAGED);
    const from = e.at + 30 + h.getUint16(26, true) + h.getUint16(28, true);
    const { text, size } = await unpack(f.slice(from, from + e.size), e.method === 8, left);
    left -= size;
    yield text;
  }
}
async function unpack(b: Blob, packed: boolean, max: number): Promise<{ text: string; size: number }> {
  let s: ReadableStream<Uint8Array> = b.stream() as any;
  if (packed) {
    try { s = s.pipeThrough(new DecompressionStream('deflate-raw' as CompressionFormat) as any); } catch { throw new Error('This browser is too old to open the .zip file. Unpack it and choose the conversations.json inside it.'); }
  }
  const r = s.getReader(), d = new TextDecoder(); // no for-await: Safari has none on streams
  const out: string[] = []; let size = 0;
  for (;;) {
    let x: ReadableStreamReadResult<Uint8Array>;
    try { x = await r.read(); } catch { throw new Error(DAMAGED); }
    if (x.done) break;
    size += x.value.length;
    if (size > max) { void r.cancel().catch(() => {}); throw new Error(`The chats in this file are larger than ${MAX_UNPACKED / 1e6} MB, so they were not read.`); }
    out.push(d.decode(x.value, { stream: true }));
  }
  return { text: out.join('') + d.decode(), size };
}

/** Reads an export file. `model` is the model the imported chats continue with. */
export async function readExport(f: Blob, model: string, now = Date.now()): Promise<Found> {
  const head = f.size >= 4 ? (await bytesOf(f, 0, 4)).getUint32(0, true) : 0;
  const zip = head === 0x04034b50;
  if (!zip && f.size > MAX_UNPACKED) throw new Error(`This file is larger than ${MAX_UNPACKED / 1e6} MB, so it was not read.`);
  const found = new Map<string, Chat>(); let source: Source | undefined, skipped = 0;
  const take = (text: string) => {
    let j: any;
    try { j = JSON.parse(text.replace(/^\ufeff/, '')); } catch { throw new Error(zip ? DAMAGED : NOT_EXPORT); }
    const list: unknown[] = Array.isArray(j) ? j : isObj(j) && Array.isArray(j.conversations) ? j.conversations : isObj(j) ? [j] : [];
    for (const c of list) {
      const from: Source | undefined = isObj(c) && isObj(c.mapping) ? 'chatgpt' : isObj(c) && Array.isArray(c.chat_messages) ? 'claude' : undefined;
      if (!from) { skipped++; continue; }
      source ??= from;
      const chat = from === 'chatgpt' ? fromChatGpt(c as any, model, now) : fromClaude(c as any, model, now);
      if (chat) found.set(chat.id, chat); else skipped++;
    }
  };
  if (zip) for await (const text of conversationFiles(f)) take(text); else take(await f.text());
  if (!source) throw new Error(NOT_EXPORT);
  return { source, chats: [...found.values()], skipped };
}

// ---- the two formats ----
interface Piece { role: 'user' | 'assistant'; text: string; time: number; doc?: Msg['doc'] }
const NO_PICTURE = '[Picture: not part of the import]';

/** Marks ChatGPT puts into the text for its own page (sources, buttons): private-use characters around a code. */
const clean = (s: string) => s.replace(/\ue200[^\ue201]{0,2000}\ue201/g, '').replace(/[\ue200-\ue206]/g, '').replace(/\u3010\d+(?::\d+)?\u2020[^\u3011]{0,200}\u3011/g, '');

function fromChatGpt(c: Record<string, any>, model: string, now: number): Chat | undefined {
  const map = c.mapping as Record<string, any>;
  // From the last message back to the first: the version of the chat that was open. Other versions of an edited
  // question or a repeated answer are not taken.
  let id: string | undefined = typeof c.current_node === 'string' && Object.hasOwn(map, c.current_node) ? c.current_node : lastNode(map);
  const path: any[] = [], seen = new Set<string>();
  while (id && Object.hasOwn(map, id) && !seen.has(id)) { seen.add(id); const n = map[id]; if (isObj(n?.message)) path.push(n.message); id = typeof n?.parent === 'string' ? n.parent : undefined; }
  const pieces: Piece[] = [];
  for (const m of path.reverse()) {
    const role = m.author?.role;
    if ((role !== 'user' && role !== 'assistant') || m.metadata?.is_visually_hidden_from_conversation === true) continue;
    if (m.recipient !== undefined && m.recipient !== null && m.recipient !== 'all') continue; // a call to a tool
    const t = m.content?.content_type;
    if (t !== 'text' && t !== 'multimodal_text') continue;
    const parts: string[] = (Array.isArray(m.content.parts) ? m.content.parts : []).map((p: unknown) => typeof p === 'string' ? p
      : !isObj(p) ? '' : p.content_type === 'audio_transcription' ? str(p.text) : /image/.test(str(p.content_type)) ? NO_PICTURE : '');
    pieces.push({ role, text: clean(parts.filter(Boolean).join('\n\n')), time: Number(m.create_time) * 1000 });
  }
  return build('chatgpt', str(c.conversation_id) || str(c.id), str(c.title), Number(c.create_time) * 1000, Number(c.update_time) * 1000, pieces, model, now);
}
/** Without a current message: the newest message nothing follows. */
function lastNode(map: Record<string, any>): string | undefined {
  let best: string | undefined, at = -Infinity;
  for (const [k, n] of Object.entries(map)) {
    if (!isObj(n) || (Array.isArray(n.children) && n.children.length)) continue;
    const t = Number(n.message?.create_time) || 0;
    if (t >= at) { at = t; best = k; }
  }
  return best;
}

/** U-claudebranch: when the messages name the one they follow, only the version of the chat that was open (else the one
 *  with the newest message), as for ChatGPT. Without such names, or when they do not add up, all in the file's order. */
function lastVersion(all: any[], leaf: string): any[] {
  const byId = new Map<string, any>(all.filter((m) => isObj(m) && str(m.uuid)).map((m) => [m.uuid, m]));
  const parents = new Map<string, number>();
  for (const m of byId.values()) { const p = str(m.parent_message_uuid); if (p) parents.set(p, (parents.get(p) ?? 0) + 1); }
  if (![...parents.values()].some((n) => n > 1)) return all; // one version only
  let at = byId.has(leaf) ? leaf : '';
  if (!at) for (const [id, m] of byId) if (!parents.has(id) && (!at || str(m.created_at) >= str(byId.get(at).created_at))) at = id;
  const path: any[] = [], seen = new Set<string>();
  while (byId.has(at) && !seen.has(at)) { seen.add(at); const m = byId.get(at); path.push(m); at = str(m.parent_message_uuid); }
  return path.length ? path.reverse() : all;
}

function fromClaude(c: Record<string, any>, model: string, now: number): Chat | undefined {
  const pieces: Piece[] = [];
  for (const m of lastVersion(c.chat_messages as any[], str(c.current_leaf_message_uuid))) {
    if (!isObj(m) || (m.sender !== 'human' && m.sender !== 'assistant')) continue;
    const parts = Array.isArray(m.content) ? m.content.filter((p: any) => isObj(p) && p.type === 'text').map((p: any) => str(p.text)).filter(Boolean) : [];
    let text = parts.length ? parts.join('\n\n') : str(m.text);
    const docs = (Array.isArray(m.attachments) ? m.attachments : []).filter((a: any) => isObj(a) && str(a.extracted_content));
    const files = (Array.isArray(m.files) ? m.files : []).filter((a: any) => isObj(a) && str(a.file_name) && !docs.some((d: any) => d.file_name === a.file_name));
    if (files.length) text = [text, ...files.map((a: any) => `[File: ${str(a.file_name).slice(0, 200)}, not part of the import]`)].filter(Boolean).join('\n\n');
    let doc: Msg['doc'];
    if (docs.length) {
      const all = docs.map((a: any) => (docs.length > 1 ? `${str(a.file_name) || 'Attachment'}:\n` : '') + str(a.extracted_content)).join('\n\n');
      doc = { name: docs.map((a: any) => str(a.file_name) || 'Attachment').join(', ').slice(0, 200), chars: Math.min(all.length, MAX_DOC), text: all.slice(0, MAX_DOC), ...(all.length > MAX_DOC ? { truncated: true } : {}) };
    }
    pieces.push({ role: m.sender === 'human' ? 'user' : 'assistant', text, time: Date.parse(str(m.created_at)), doc });
  }
  return build('claude', str(c.uuid), str(c.name), Date.parse(str(c.created_at)), Date.parse(str(c.updated_at)), pieces, model, now);
}

/** The id follows from the source's own id, so importing the same export again makes no second copy. */
export const importId = (source: Source, id: string, n = 0) => bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(['r0-import', source, id, n])))).slice(0, 16);

function build(source: Source, id: string, title: string, created: number, updated: number, pieces: Piece[], model: string, now: number): Chat | undefined {
  const ok = (t: number) => Number.isFinite(t) && t > 0 && t <= now;
  const messages: Msg[] = [];
  let last = ok(created) ? created - 1 : 0;
  const restored = { kind: source, at: new Date(now).toISOString() };
  for (const p of pieces) {
    const text = p.text.trim();
    if (!text && !p.doc) continue;
    const prev = messages.at(-1);
    // One turn each: an answer in several pieces (around a search, say) is one answer, and models refuse two in a row.
    if (prev && prev.role === p.role && !(prev.doc && p.doc)) { prev.content = [prev.content, text].filter(Boolean).join('\n\n'); if (p.doc) prev.doc = p.doc; continue; }
    last = Math.max(last + 1, ok(p.time) ? p.time : 0); // every message has its own time, in order
    messages.push({ role: p.role, content: text, at: new Date(last).toISOString(), ...(p.doc ? { doc: p.doc } : {}), ...(p.role === 'assistant' ? { restored } : {}) });
  }
  if (!messages.length) return undefined;
  const first = messages[0].at, end = messages.at(-1)!.at;
  const key = id || JSON.stringify([title, first, messages[0].content.slice(0, 200)]);
  const name = title.replace(/\s+/g, ' ').trim() || messages[0].content.replace(/\[(?:File|Picture): ?[^\]]*\]/g, '').replace(/\s+/g, ' ').trim() || messages[0].doc?.name || 'Chat';
  return cleanChat({
    id: importId(source, key), title: name.slice(0, 80), model, createdAt: ok(created) ? new Date(created).toISOString() : first,
    updatedAt: ok(updated) && updated >= Date.parse(end) ? new Date(updated).toISOString() : end, ttl: null, messages,
    cacheSecret: bytesToHex(randomBytes(32)), saltSecret: bytesToHex(randomBytes(32)),
  }, now);
}
