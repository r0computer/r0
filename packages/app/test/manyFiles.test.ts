import { describe, it, expect } from 'vitest';
import { docsOf, docFields, nameList } from '../src/lib/msgDocs.ts';
import { docsMessage, docMessage } from '../src/lib/docs.ts';
import { withUserMessage, editDraft } from '../src/lib/turns.ts';
import { toWire } from '../src/lib/send.ts';
import { cleanChat } from '../src/lib/chatSchema.ts';
import { roughTokens } from '../src/lib/limits.ts';
import { chatText } from '../src/lib/chatText.ts';
import { search } from '../src/lib/search.ts';
import { conversationTexts } from '../src/lib/linkCheck.ts';
import { newChat } from '../src/lib/chats.ts';

const A = { name: 'a.txt', text: 'alpha' }, B = { name: 'b.pdf', text: 'beta', pages: 2, truncated: true }, C = { name: 'c.csv', text: 'gamma' };
const three = () => withUserMessage(newChat('m'), 'compare them', [A, B, C]);

describe('U-manyfiles: several documents in one message', () => {
  it('sends all of them, in order, once, in the user message', () => {
    const w = toWire(three());
    expect(w).toHaveLength(1);
    expect(w[0].role).toBe('user');
    const t = w[0].content as string;
    expect(t).toMatch(/attached 3 documents[\s\S]*<document name="a\.txt">\nalpha\n<\/document>[\s\S]*<document name="b\.pdf">\nbeta\n<\/document>[\s\S]*<document name="c\.csv">\ngamma\n<\/document>\n\ncompare them$/);
    expect(t).toContain('Only the first part of "b.pdf" is here');
  });
  it('one document reads exactly as before', () => {
    expect(docsMessage([A])).toBe(docMessage('a.txt', 'alpha'));
    expect(docsMessage([])).toBe('');
    expect(docFields([A])).toEqual({ doc: { name: 'a.txt', chars: 5, text: 'alpha' } });
    expect(docFields([])).toEqual({});
  });
  it('editing gives all of them back', () => {
    expect(editDraft(three())!.docs).toEqual([A, B, C]);
  });
  it('survive a backup or sync, and damaged ones are dropped', () => {
    const c = JSON.parse(JSON.stringify(three()));
    expect(docsOf(cleanChat(c)!.messages[0]).map((d) => d.name)).toEqual(['a.txt', 'b.pdf', 'c.csv']);
    c.messages[0].docs[1].text = 5;
    expect(docsOf(cleanChat(c)!.messages[0]).map((d) => d.name)).toEqual(['a.txt']);
    delete c.messages[0].doc; c.messages[0].docs = [{ name: 'x', chars: 1, text: 'x' }];
    expect(cleanChat(c)!.messages[0].docs).toBeUndefined();
  });
  it('count for the length notice, the search, the text copy and the link check', () => {
    const c = three();
    expect(roughTokens(c)).toBe(Math.round((12 + 5 + 4 + 5) / 4));
    expect(search('c.csv', [c])).toHaveLength(1);
    expect(chatText(c)).toMatch(/Attached: a\.txt[\s\S]*Attached: b\.pdf[\s\S]*Attached: c\.csv/);
    expect(conversationTexts(c.messages)).toEqual(['compare them', 'alpha', 'beta', 'gamma']);
  });
  it('names lists in words', () => {
    expect([[], ['a'], ['a', 'b'], ['a', 'b', 'c'], ['a', 'b', 'c', 'd']].map(nameList)).toEqual(['', 'a', 'a and b', 'a, b and c', 'a, b and 2 more']);
  });
});
