import { describe, expect, it } from 'vitest';
import { findAll, search, terms } from '../src/lib/search.ts';
import { newChat, type Chat, type Msg } from '../src/lib/chats.ts';
import { docFields } from '../src/lib/msgDocs.ts';

const m = (role: Msg['role'], content: string, more: Partial<Msg> = {}): Msg => ({ role, content, at: '2026-12-21T10:00:00Z', ...more });
const chat = (title: string, messages: Msg[]): Chat => ({ ...newChat('m'), title, messages });

describe('U-searchjump', () => {
  it('names the message that holds most of the words, the first of equals', () => {
    const c = chat('Trip', [m('user', 'a lake'), m('assistant', 'cold water'), m('user', 'which lake is cold'), m('assistant', 'the cold lake')]);
    const [h] = search('cold lake', [c]);
    expect(h.msg).toBe(2);
    expect(h.snippet?.match).toBe('cold');
    expect(search('water', [c])[0].msg).toBe(1);
    const [t] = search('trip', [c]);
    expect(t.inTitle).toBe(true);
    expect(t.msg).toBeUndefined();
  });
  it('shows a piece of the text also when the first word is only in the title', () => {
    const [h] = search('trip water', [chat('Trip', [m('assistant', 'cold water')])]);
    expect(h).toMatchObject({ msg: 0, snippet: { match: 'water' } });
  });
  it('looks into attached documents, after what is on screen', () => {
    const doc = docFields([{ name: 'a.pdf', text: 'nothing' }, { name: 'lease.pdf', text: 'The notice period is ninety days.' }]);
    const c = chat('Contract', [m('user', 'summarize', doc), m('assistant', 'A lease.')]);
    expect(search('ninety', [c])[0]).toMatchObject({ msg: 0, inDoc: 'lease.pdf', snippet: { match: 'ninety' } });
    const d = chat('Contract', [m('user', 'summarize', doc), m('assistant', 'Ninety days.')]);
    const [h] = search('ninety', [d]);
    expect(h.msg).toBe(1);
    expect(h.inDoc).toBeUndefined();
  });
  it('finds a second answer (compare)', () => {
    expect(search('walnut', [chat('x', [m('user', 'q'), m('assistant', 'oak', { alt: m('assistant', 'walnut') })])])[0].msg).toBe(1);
  });
  it('finds accents stored as separate marks (macOS file names, PDFs), typed either way', () => {
    const c = chat('x', [m('user', 'Mon re\u0301sume\u0301 est pre\u0302t')]);
    for (const q of ['resume', 'résumé', 're\u0301sume\u0301', 'pret']) expect(search(q, [c]), q).toHaveLength(1);
    expect(search('résumé', [c])[0].snippet?.match).toBe('résumé');
  });
  it('findAll gives offsets into the text as it is', () => {
    const cut = (t: string, q: string) => findAll(t, terms(q)).map(([a, b]) => t.slice(a, b));
    expect(cut('Zürich, zurich, ZÜRICH', 'zurich')).toEqual(['Zürich', 'zurich', 'ZÜRICH']);
    expect(cut('un re\u0301sume\u0301 court', 'resume court')).toEqual(['re\u0301sume\u0301', 'court']);
    expect(cut('😀 İzmir 😀 izmir', 'izmir')).toHaveLength(2);
    expect(findAll('aaaa', ['a'], 2)).toHaveLength(2);
  });
  it('stays quick with long documents', () => {
    const text = 'Lorem ipsum dolor sit amet, größer. '.repeat(3300);
    const many = Array.from({ length: 60 }, (_, i) => chat(`c${i}`, [m('user', 'q', docFields([{ name: 'd.pdf', text }]))]));
    search('dolor', many);
    const t = performance.now();
    search('dolor amet', many);
    expect(performance.now() - t).toBeLessThan(1500);
  });
});
