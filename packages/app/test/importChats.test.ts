// U-import: exports of ChatGPT and Claude, read on the device.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { deflateRawSync } from 'node:zlib';
const store = new Map<string, string>();
vi.mock('../src/lib/vault.ts', () => ({
  get: async (k: string) => (store.has(k) ? JSON.parse(store.get(k)!) : undefined),
  put: async (k: string, v: unknown) => { store.set(k, JSON.stringify(v)); },
  del: async (k: string) => { store.delete(k); },
  update: async (k: string, f: (o: any) => any) => { const n = f(store.has(k) ? JSON.parse(store.get(k)!) : undefined); if (n !== undefined) store.set(k, JSON.stringify(n)); },
}));
const { readExport, importId } = await import('../src/lib/importChats.ts');
const chats = await import('../src/lib/chats.ts');
beforeEach(() => store.clear());

const NOW = Date.parse('2026-12-21T16:00:00Z');
const msg = (role: string, parts: unknown[], t: number, more: any = {}) => ({ author: { role }, content: { content_type: 'text', parts }, create_time: t, recipient: 'all', ...more });
const tree = (list: any[], extra: any = {}) => {
  const mapping: any = { root: { id: 'root', message: null, parent: null, children: ['n0'] } };
  list.forEach((m, i) => { mapping['n' + i] = { id: 'n' + i, message: m, parent: i ? 'n' + (i - 1) : 'root', children: i + 1 < list.length ? ['n' + (i + 1)] : [] }; });
  return { title: 'Trip', conversation_id: 'c1', create_time: 1750000000, update_time: 1750000500, current_node: 'n' + (list.length - 1), mapping: { ...mapping, ...extra } };
};
const T = 1750000000;
const gpt = tree([
  msg('system', [''], T, { metadata: { is_visually_hidden_from_conversation: true } }),
  msg('user', ['about me'], T, { content: { content_type: 'user_editable_context', user_profile: 'secret' } }),
  msg('user', ['Where to go?'], T + 1),
  msg('assistant', [''], T + 2, { content: { content_type: 'thoughts', thoughts: [{ content: 'hmm' }] } }),
  msg('assistant', ['search("x")'], T + 2, { recipient: 'web.run' }),
  msg('tool', ['result'], T + 2),
  msg('assistant', ['Go to Rome \ue200cite\ue202turn0search1\ue201.'], T + 3),
  msg('assistant', ['Or Oslo\u30104:1\u2020source\u3011.'], T + 3),
  msg('user', [{ content_type: 'image_asset_pointer', asset_pointer: 'x' }, 'And this?'], T + 9, { content: { content_type: 'multimodal_text', parts: [{ content_type: 'image_asset_pointer' }, 'And this?'] } }),
], { old: { id: 'old', message: msg('assistant', ['another version'], T + 4), parent: 'n2', children: [] } });
const claude = { uuid: 'u1', name: '', created_at: '2026-01-02T10:00:00.000000Z', updated_at: '2026-01-02T10:05:00.000000Z', chat_messages: [
  { sender: 'human', text: 'Sum up', content: [{ type: 'text', text: 'Sum up' }], created_at: '2026-01-02T10:00:00Z', attachments: [{ file_name: 'a.txt', extracted_content: 'long text' }], files: [{ file_name: 'a.txt' }, { file_name: 'p.png' }] },
  { sender: 'assistant', text: 'x', content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: 'Short.' }, { type: 'tool_use', name: 't' }], created_at: '2026-01-02T10:01:00Z', attachments: [], files: [] },
] };
const file = (x: unknown) => new Blob([typeof x === 'string' ? x : JSON.stringify(x)]);
function zip(files: Record<string, string>, stored = false): Blob {
  const parts: Buffer[] = [], dir: Buffer[] = []; let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), raw = Buffer.from(text), d = stored ? raw : deflateRawSync(raw);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(stored ? 0 : 8, 8); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(stored ? 0 : 8, 10); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, d); dir.push(c, n); at += 30 + n.length + d.length;
  }
  const size = dir.reduce((s, b) => s + b.length, 0), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(size, 12); e.writeUInt32LE(at, 16);
  return new Blob([Buffer.concat([...parts, ...dir, e]) as any]);
}

describe('U-import', () => {
  it('ChatGPT: the open version of a chat, only what people see, one turn each', async () => {
    const r = await readExport(file([gpt]), 'm', NOW);
    expect(r).toMatchObject({ source: 'chatgpt', skipped: 0 });
    const c = r.chats[0];
    expect(c).toMatchObject({ id: importId('chatgpt', 'c1'), title: 'Trip', model: 'm', ttl: null, updatedAt: new Date(1750000500_000).toISOString() });
    expect(c.messages.map((m) => [m.role, m.content])).toEqual([['user', 'Where to go?'], ['assistant', 'Go to Rome .\n\nOr Oslo.'], ['user', '[Picture: not part of the import]\n\nAnd this?']]);
    expect(c.messages[1].restored?.kind).toBe('chatgpt'); expect(c.messages[1].verify).toBeUndefined();
    expect(new Set(c.messages.map((m) => m.at)).size).toBe(3);
    expect(JSON.stringify(c)).not.toMatch(/secret|hmm|search\(|another version/);
  });
  it('Claude: attachments become the document of the message, other files are named', async () => {
    const c = (await readExport(file([claude]), 'm', NOW)).chats[0];
    expect(c.title).toBe('Sum up');
    expect(c.messages).toHaveLength(2);
    expect(c.messages[0]).toMatchObject({ role: 'user', doc: { name: 'a.txt', text: 'long text', chars: 9 } });
    expect(c.messages[1]).toMatchObject({ role: 'assistant', content: 'Short.', restored: { kind: 'claude' } });
  });
  it('Claude: of an edited message only the last version (U-claudebranch)', async () => {
    const ROOT = '00000000-0000-4000-8000-000000000000';
    const m = (uuid: string, parent: string, sender: string, text: string, min: number) => ({ uuid, parent_message_uuid: parent, sender, text, created_at: new Date(NOW - 3_600_000 + min * 60_000).toISOString() });
    const list = [m('a', ROOT, 'human', 'first try', 1), m('b', 'a', 'assistant', 'old answer', 2), m('c', ROOT, 'human', 'second try', 3), m('d', 'c', 'assistant', 'new answer', 4)];
    const read = async (x: object) => (await readExport(file([{ uuid: 'k', name: 'T', created_at: list[0].created_at, updated_at: list[3].created_at, chat_messages: list, ...x }]), 'm', NOW)).chats[0].messages.map((y) => y.content);
    expect(await read({})).toEqual(['second try', 'new answer']);
    expect(await read({ current_leaf_message_uuid: 'b' })).toEqual(['first try', 'old answer']);
    expect(await read({ chat_messages: [list[0], list[1]] })).toEqual(['first try', 'old answer']);
    expect(await read({ chat_messages: [{ ...list[0], parent_message_uuid: 'b' }, list[1], m('x', 'a', 'assistant', 'loop', 5)] })).toEqual(['old answer', 'first try', 'loop']); // a loop ends
  });
  it('reads the conversation files of a zip (one or several), packed or stored, and nothing else in it', async () => {
    const two = { ...gpt, conversation_id: 'c2' };
    for (const stored of [false, true]) {
      const r = await readExport(zip({ 'x/conversations-000.json': JSON.stringify([gpt]), 'x/conversations-001.json': JSON.stringify([two]), 'user.json': '{"email":"x"}', 'shared_conversations.json': '[{}]' }, stored), 'm', NOW);
      expect(r.chats).toHaveLength(2); expect(r.skipped).toBe(0);
    }
  });
  it('says what is wrong with a file that is not an export', async () => {
    for (const f of [file('hello'), file({ a: 1 }), file([]), zip({ 'a.txt': 'x' })]) await expect(readExport(f, 'm', NOW)).rejects.toThrow(/not a data export/);
    const z = zip({ 'conversations.json': JSON.stringify([gpt]) });
    await expect(readExport(z.slice(0, z.size - 30), 'm', NOW)).rejects.toThrow(/damaged/);
  });
  it('damaged or hostile entries are left out, never thrown on', async () => {
    const loop = { mapping: { a: { message: msg('user', ['hi'], T), parent: 'b' }, b: { message: msg('assistant', ['yo'], T), parent: 'a' } }, current_node: 'a', id: 'l' };
    const bad = [null, 5, { mapping: { __proto__: null, x: 7 } }, { chat_messages: [null, { sender: 'human' }] }, { mapping: {}, current_node: 'constructor' }, loop, { mapping: { a: { message: { author: { role: 'user' }, content: { content_type: 'text', parts: 'no' } } } } }];
    const r = await readExport(file(bad), 'm', NOW);
    expect(r.chats).toHaveLength(1); expect(r.skipped).toBe(6);
    expect(r.chats[0].messages.map((m) => m.content)).toEqual(['yo', 'hi']);
    const future = await readExport(file([{ ...gpt, create_time: 9e12, update_time: 9e12 }]), 'm', NOW);
    expect(Date.parse(future.chats[0].updatedAt)).toBeLessThanOrEqual(NOW);
  });
  it('adds to one folder; again makes no copies, keeps what was continued here, and brings back what was deleted', async () => {
    const { chats: list } = await readExport(file([gpt, claude]), 'm', NOW);
    const next = (c: any, n: number) => importId('chatgpt', c.id, n);
    expect(await chats.addImported(list, 'From ChatGPT', next, () => false)).toEqual({ added: 2, already: 0 });
    const idx = await chats.index(), [folder] = await chats.folders();
    expect(idx.map((i) => i.folder)).toEqual([folder.id, folder.id]);
    const c = (await chats.load(list[0].id))!; c.messages.push({ role: 'user', content: 'more', at: new Date().toISOString() }); await chats.save(c);
    expect(await chats.addImported(list, 'From ChatGPT', next, () => false)).toEqual({ added: 0, already: 2 });
    expect((await chats.load(list[0].id))!.messages).toHaveLength(4); expect(await chats.folders()).toHaveLength(1);
    await chats.remove(list[0].id);
    expect(await chats.addImported(list, 'From ChatGPT', next, (id) => id === list[0].id)).toEqual({ added: 1, already: 1 });
    expect(await chats.exists(list[0].id)).toBe(false); expect(await chats.index()).toHaveLength(2);
    expect(await chats.addImported(list, 'From ChatGPT', next, (id) => id === list[0].id)).toEqual({ added: 0, already: 2 });
  });
});
