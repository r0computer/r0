import { beforeAll, describe, it, expect, afterEach } from 'vitest';
import { shieldWire, shieldedRequest, runShielded, setShieldedTransport, isShielded, NOT_YET, THOUGHT_TOO_LONG, type ChatShield } from '../src/lib/shieldTurn';
import { runTurn } from '../src/lib/send';
import { mergeShield, type Chat } from '../src/lib/chats';
import { cleanChat } from '../src/lib/chatSchema';
import { preview } from '../src/ui/ShieldPanel';
import type { Config, Model } from '../src/lib/api';
import { loadShieldWords } from '../src/lib/shield.ts';

// REVIEW-B: as in the app, the word lists are loaded before anything is checked
beforeAll(async () => { await loadShieldWords(); });

const model: Model = { id: 'shielded/x', name: 'X', provider: 'p', credits: 3, context: 1000, maxOutput: 100 };
const cfg = { models: [], shielded: { models: [model] } } as unknown as Config;
const at = '2026-12-22T00:00:00.000Z';
const chatOf = (msgs: [string, string][], shield?: ChatShield): Chat => ({
  id: 'ab', title: 'New chat', model: model.id, createdAt: at, updatedAt: at, ttl: null,
  messages: msgs.map(([role, content]) => ({ role: role as 'user', content, at })), ...(shield ? { shield } : {}),
});
const text = (c: unknown) => (typeof c === 'string' ? c : JSON.stringify(c));

afterEach(() => setShieldedTransport(undefined));

describe('shieldTurn: the request a Shielded provider gets', () => {
  it('swaps personal data in every message and keeps placeholders across turns', () => {
    const c = chatOf([['user', 'My name is Maria Lopez, mail maria@example.com'], ['assistant', 'Hello Maria Lopez.'], ['user', 'Write to maria@example.com for me']]);
    const r = shieldedRequest(c, [], new Date(at));
    const all = r.wire.map((w) => text(w.content)).join('\n');
    expect(all).not.toContain('Maria Lopez');
    expect(all).not.toContain('maria@example.com');
    expect(r.wire[2].content).toBe('Hello [PERSON_1].'); // the answer as stored is swapped again the same way
    expect(text(r.wire[3].content)).toContain('[EMAIL_1]');
    expect(r.wire[0].role).toBe('system'); // date line only, no cache tag
    expect(text(r.wire[0].content)).toMatch(/^Today is /);
    // the next turn hands out the same placeholders
    const again = shieldedRequest({ ...c, shield: r.map }, []);
    expect(again.map.entries).toEqual(r.map.entries);
  });

  it('S1-open: the owner\'s sample texts (English, Turkish, lower case) reach the provider with no name, email or phone', () => {
    const en = 'My name is Mehmet Y\u0131lmaz, my email is mehmet@example.com and my phone is 0532 000 00 00. Write a short message to my landlord Ay\u015fe Demir about a broken heater.';
    const tr = "Benim ad\u0131m Mehmet Y\u0131lmaz, e-postam mehmet@example.com ve telefonum 0532 000 00 00. Ev sahibim Ay\u015fe Demir'e bozuk kalorifer hakk\u0131nda k\u0131sa bir mesaj yaz.";
    for (const t of [en, tr, en.toLowerCase(), tr.toLowerCase()]) {
      const c = chatOf([['user', t], ['assistant', 'Dear Ay\u015fe Demir, the heater at Mehmet Y\u0131lmaz\'s flat is broken.'], ['user', 'shorter please']]);
      const all = shieldedRequest(c, [], new Date(at)).wire.map((w) => text(w.content)).join('\n').toLowerCase();
      for (const v of ['mehmet', 'y\u0131lmaz', 'ay\u015fe', 'demir', 'example.com', '0532', '000 00 00']) expect(all, `${v} in: ${t}`).not.toContain(v);
      expect(all).toContain('[person_1]'); expect(all).toContain('[person_2]'); expect(all).toContain('[email_1]'); expect(all).toContain('[phone_1]');
    }
  });

  it('follows shown words, words hidden in the chat and the always-hide list', () => {
    const c = chatOf([['user', 'My name is Maria Lopez and I work on Project Falcon at Northwind']]);
    const r = shieldWire([{ role: 'user', content: c.messages[0].content }], { entries: [], show: ['Maria Lopez'], hide: ['Northwind'] }, ['Project Falcon']);
    expect(r.wire[0].content).toBe('My name is Maria Lopez and I work on [HIDDEN_1] at [HIDDEN_2]');
    expect(r.map.show).toEqual(['Maria Lopez']);
    expect(r.map.hide).toEqual(['Northwind']);
  });

  it('memory notes never go to a Shielded provider, also when the chat picked them on a Verified model first (U-shieldmemory)', () => {
    const c: Chat = { ...chatOf([['user', 'What should I eat tonight?']]), memory: [{ id: 'm-1', text: 'I am allergic to penicillin and live in Utrecht' }], persona: { id: 'p', name: 'Cook', prompt: 'Answer like a cook.' } };
    const r = shieldedRequest(c, [], new Date(at));
    const all = r.wire.map((w) => text(w.content)).join('\n');
    expect(all).not.toContain('penicillin');
    expect(all).not.toContain('Notes the user saved');
    expect(all).toContain('Answer like a cook.'); // the persona the user picked still goes (and is shown in the preview)
  });

  it('sends no pictures', () => {
    const r = shieldWire([{ role: 'user', content: [{ type: 'text', text: 'see a@example.com' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }], { entries: [] }, []);
    expect(r.wire[0].content).toEqual([{ type: 'text', text: 'see [EMAIL_1]' }]);
  });
});

describe('shieldTurn: one turn', () => {
  it('a gateway without the Shielded route (404): nothing was sent, said plainly', async () => {
    let map: ChatShield | undefined;
    // eslint-disable-next-line require-yield
    setShieldedTransport(async function* () { throw Object.assign(new Error('Shielded models are not switched on'), { status: 404 }); });
    const m = await runShielded(cfg, chatOf([['user', 'mail a@example.com']]), model, { onVerified() {}, onDelta() {}, onShield: (x) => (map = x) });
    expect(m.error).toBe(NOT_YET);
    expect(m.shielded).toBe(true);
    expect(map?.entries[0].value).toBe('a@example.com');
  });

  it('runTurn takes the Shielded path, the answer is restored on the device, also when a placeholder is split', async () => {
    let seen = '';
    setShieldedTransport(async function* (_c, a) {
      seen = a.messages.map((x) => text(x.content)).join('\n');
      for (const d of ['Sure [PER', 'SON_1], I will write to [EMAIL_', '1].']) yield { delta: d };
      yield { finish: {} };
    });
    const deltas: string[] = [];
    const m = await runTurn(cfg, chatOf([['user', 'My name is Maria Lopez, mail maria@example.com']]), { onVerified() { throw new Error('no enclave check'); }, onDelta: (t) => deltas.push(t) });
    expect(seen).not.toContain('Maria');
    expect(m.content).toBe('Sure Maria Lopez, I will write to maria@example.com.');
    expect(deltas.every((d) => !/\[(PER|EMAIL_)$/.test(d))).toBe(true);
    expect(isShielded(cfg, model.id)).toBe(true);
    expect(isShielded(cfg, 'demo/llama-sim')).toBe(false);
  });

  it('U-shieldthink: the reasoning is shown while the model thinks, with values restored; thinking to the limit says so', async () => {
    setShieldedTransport(async function* () {
      for (const r of ['I should greet [PER', 'SON_1] ', 'warmly.']) yield { reasoning: r };
      yield { delta: 'Hello [PERSON_1].' };
      yield { finish: { reason: 'stop' } };
    });
    const seen: string[] = [];
    const m = await runTurn(cfg, chatOf([['user', 'My name is Maria Lopez']]), { onVerified() {}, onDelta() {}, onReasoning: (t) => seen.push(t) });
    expect(m.reasoning).toBe('I should greet Maria Lopez warmly.');
    expect(m.content).toBe('Hello Maria Lopez.');
    expect(seen.every((t) => !t.includes('[PER'))).toBe(true);
    setShieldedTransport(async function* () { yield { reasoning: 'long thought' }; yield { finish: { reason: 'length' } }; });
    const cut = await runTurn(cfg, chatOf([['user', 'hi']]), { onVerified() {}, onDelta() {} });
    expect(cut.error).toBe(THOUGHT_TOO_LONG);
    expect(cut.reasoning).toBe('long thought');
  });

  it('web search is refused for a Shielded model', async () => {
    const m = await runTurn(cfg, chatOf([['user', 'hi']]), { onVerified() {}, onDelta() {} }, undefined, true);
    expect(m.error).toMatch(/Web search is not available/);
  });
});

describe('shieldTurn: stored with the chat', () => {
  it('the vault schema keeps a well-formed map and drops a bad one', () => {
    const shield = { entries: [{ token: '[EMAIL_1]', kind: 'email', value: 'a@example.com' }], show: ['Maria'], hide: ['Falcon'] };
    const c = chatOf([['user', 'x']], shield as ChatShield);
    c.messages.push({ role: 'assistant', content: 'y', at, shielded: true });
    const ok = cleanChat(c, Date.parse(at) + 1000)!;
    expect(ok.shield).toEqual(shield);
    expect(ok.messages[1].shielded).toBe(true);
    expect(cleanChat({ ...c, shield: { entries: [{ token: 'EMAIL', kind: 'email', value: 'a' }] } }, Date.parse(at) + 1000)!.shield).toBeUndefined();
  });

  it('a stored map only grows, a placeholder keeps its value', () => {
    const a = { entries: [{ token: '[EMAIL_1]', kind: 'email' as const, value: 'a@example.com' }] };
    const b = { entries: [{ token: '[EMAIL_1]', kind: 'email' as const, value: 'other@example.com' }, { token: '[PERSON_1]', kind: 'name' as const, value: 'Ann' }], show: ['x'] };
    expect(mergeShield(a, b)).toEqual({ entries: [a.entries[0], b.entries[1]], show: ['x'] });
  });

  it('the preview shows placeholders for hidden items and the words shown on purpose', () => {
    const p = preview('My name is Maria Lopez, card 4111 1111 1111 1111', { entries: [], show: ['Maria Lopez'] }, []);
    expect(p.all.map((s) => s.text)).toEqual(['Maria Lopez', '4111 1111 1111 1111']);
    expect(p.text).toBe('My name is Maria Lopez, card [CARD_1]');
    expect(p.sensitive).toBe(false);
    expect(preview('my therapist said I have anxiety', { entries: [] }, []).sensitive).toBe(true);
  });
});

describe('S1-ux: when the full preview opens', () => {
  it('first message of a chat, a new value or kind, sensitive text and the setting open it; a repeat sends with one line', async () => {
    const { needsPreview } = await import('../src/lib/shieldTurn');
    expect(needsPreview(undefined, ['hello'], [], false)).toMatchObject({ show: true, why: 'first' });
    const r = shieldedRequest(chatOf([['user', 'My name is Maria Lopez']]), [], new Date(at));
    expect(r.map.sent).toBe(true);
    expect(needsPreview(r.map, ['Thanks Maria Lopez, shorter please'], [], false)).toEqual({ show: false, why: '', line: 'A name hidden' });
    expect(needsPreview(r.map, ['shorter please'], [], false)).toEqual({ show: false, why: '', line: 'Nothing found to hide' });
    expect(needsPreview(r.map, ['Also write to maria@example.com'], [], false)).toMatchObject({ show: true, why: 'new' }); // a new kind
    expect(needsPreview(r.map, ['My colleague Ann Lee too'], [], false)).toMatchObject({ show: true, why: 'new' }); // a new value
    expect(needsPreview(r.map, ['', 'Doc: call +44 20 7946 0958'], [], false)).toMatchObject({ show: true, why: 'new' }); // in a document
    expect(needsPreview(r.map, ['Maria Lopez has a cancer diagnosis'], [], false)).toMatchObject({ show: true, why: 'sensitive' });
    expect(needsPreview(r.map, ['shorter please'], [], true)).toMatchObject({ show: true, why: 'setting' });
    // a chat whose first Shielded message had nothing to hide is not "first" again
    const empty = shieldedRequest(chatOf([['user', 'hello']]), [], new Date(at)).map;
    expect(empty.entries).toEqual([]); expect(needsPreview(empty, ['and again'], [], false).show).toBe(false);
    expect(mergeShield(undefined, empty).sent).toBe(true); expect(mergeShield({ entries: [], sent: true }, { entries: [] }).sent).toBe(true);
  });
});
