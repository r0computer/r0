import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, unknown>();
vi.mock('../src/lib/vault.ts', () => ({
  get: async (k: string) => structuredClone(store.get(k)),
  put: async (k: string, v: unknown) => { store.set(k, structuredClone(v)); },
  update: async (k: string, change: (o: any) => any) => { const n = change(structuredClone(store.get(k))); if (n !== undefined) store.set(k, structuredClone(n)); return n ?? store.get(k); },
}));
const personas = await import('../src/lib/personas.ts');
const { toWire } = await import('../src/lib/send.ts');
const { demoAnswer, templateError } = await import('../../gateway/src/upstream/mock.ts');

describe('personas', () => {
  beforeEach(() => store.clear());
  it('starts with built-ins only, and they are not stored', async () => {
    expect((await personas.all()).every((p) => p.builtin)).toBe(true);
    expect(store.size).toBe(0);
  });
  it('creates, edits and deletes in the vault', async () => {
    const p = await personas.save({ name: '  Tax   helper ', prompt: ' Answer as a careful tax assistant. ' });
    expect(p.name).toBe('Tax helper');
    expect(p.prompt).toBe('Answer as a careful tax assistant.');
    const e = await personas.save({ id: p.id, name: 'Tax', prompt: 'Be careful.' });
    expect(e.id).toBe(p.id);
    expect((await personas.mine()).map((x) => x.name)).toEqual(['Tax']);
    await personas.remove(p.id);
    expect(await personas.mine()).toEqual([]);
  });
  it('a built-in id never edits the built-in; it makes a copy', async () => {
    const c = await personas.save({ id: 'b-concise', name: 'Concise (copy)', prompt: 'Shorter.' });
    expect(c.id).not.toBe('b-concise');
    expect(personas.BUILTIN.find((x) => x.id === 'b-concise')!.prompt).toMatch(/briefly/);
  });
  it('validates', async () => {
    expect(personas.validate('', 'x')).toMatch(/name/);
    expect(personas.validate('a', '  ')).toMatch(/instructions/);
    expect(personas.validate('a', 'x'.repeat(personas.MAX_PERSONA_PROMPT + 1))).toMatch(/under 4000/);
    await expect(personas.save({ name: '', prompt: 'x' })).rejects.toThrow(/name/);
  });
  it('the persona is the only system message on the wire; a document stands in the question (U-docturn)', () => {
    const chat = { id: 'c', title: 't', model: 'm', createdAt: '', updatedAt: '', ttl: null, persona: personas.forChat(personas.BUILTIN[0]),
      messages: [{ role: 'user' as const, content: 'hi', at: '', doc: { name: 'a.txt', chars: 1, text: 'x' } }] };
    const w = toWire(chat);
    expect(w[0]).toEqual({ role: 'system', content: personas.BUILTIN[0].prompt });
    expect(w).toHaveLength(2);
    expect(w[1].role).toBe('user'); expect(w[1].content).toMatch(/^The user attached a document[\s\S]*<document name="a.txt">\nx\n<\/document>\n\nhi$/);
    // a document in a later message, and one without a question: still no later system message, never an empty turn
    const later = toWire({ ...chat, messages: [{ role: 'user', content: 'q1', at: '' }, { role: 'assistant', content: 'a1', at: '' }, { ...chat.messages[0], content: '' }] });
    expect(later.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(later[3].content).toMatch(/<\/document>$/);
    expect(!!templateError({ messages: later })).toBe(false);
  });
  it('the demo enclave reports persona instructions it received', () => {
    expect(demoAnswer({ messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'hi there' }] })).toContain('persona instructions (9 characters)');
    expect(demoAnswer({ messages: [{ role: 'user', content: 'hi' }] })).not.toContain('persona');
  });
});
