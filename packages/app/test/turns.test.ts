import { describe, it, expect } from 'vitest';
import { withUserMessage, forRegenerate, editDraft, lastUserIndex } from '../src/lib/turns.ts';
import { SHORTCUTS, globalAction, display } from '../src/lib/shortcuts.ts';
import type { Chat, Msg } from '../src/lib/chats.ts';

const u = (content: string, doc?: Msg['doc']): Msg => ({ role: 'user', content, at: 't', doc });
const a = (content: string, error?: string): Msg => ({ role: 'assistant', content, at: 't', error });
const chat = (...messages: Msg[]): Chat => ({ id: 'c', title: 't', model: 'm', createdAt: 't', updatedAt: 't', ttl: null, messages });

describe('turns', () => {
  it('send appends a user message', () => {
    const c = withUserMessage(chat(u('hi'), a('hello')), 'next');
    expect(c.messages.map((m) => m.content)).toEqual(['hi', 'hello', 'next']);
  });
  it('edit replaces the last user message and its answer, nothing earlier', () => {
    const c = chat(u('one'), a('1'), u('two'), a('2'));
    expect(withUserMessage(c, 'two, fixed', undefined, 2).messages.map((m) => m.content)).toEqual(['one', '1', 'two, fixed']);
  });
  it('edit index that is not the last user message is ignored (cannot rewrite history)', () => {
    const c = chat(u('one'), a('1'), u('two'), a('2'));
    expect(withUserMessage(c, 'x', undefined, 0).messages).toHaveLength(5);
  });
  it('editDraft returns the last user message, with its document', () => {
    const c = chat(u('one'), a('1'), u('read this', { name: 'a.pdf', chars: 3, text: 'abc' }), a('2'));
    expect(editDraft(c)).toEqual({ index: 2, text: 'read this', docs: [{ name: 'a.pdf', text: 'abc' }], images: [] });
    expect(editDraft(chat())).toBeUndefined();
    expect(lastUserIndex(c)).toBe(2);
  });
  it('regenerate drops only the last answer, including a failed one', () => {
    expect(forRegenerate(chat(u('q'), a('ans')))!.messages.map((m) => m.content)).toEqual(['q']);
    expect(forRegenerate(chat(u('q'), a('', 'out of credits')))!.messages).toHaveLength(1);
    expect(forRegenerate(chat(u('q')))!.messages.map((m) => m.content)).toEqual(['q']); // closed before the answer: ask again
    expect(forRegenerate(chat())).toBeUndefined();
  });
});

describe('shortcuts', () => {
  const ev = (key: string, o: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; target: any }> = {}) =>
    ({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target: null, ...o });
  it('maps Mod to Ctrl or Cmd by platform', () => {
    expect(globalAction(ev('O', { ctrlKey: true, shiftKey: true }), false)).toBe('newChat');
    expect(globalAction(ev('O', { metaKey: true, shiftKey: true }), true)).toBe('newChat');
    expect(globalAction(ev('O', { ctrlKey: true, shiftKey: true }), true)).toBeUndefined();
    expect(display('Mod+Shift+O', true)).toBe('Cmd+Shift+O');
  });
  it('single-key shortcuts do not fire while typing', () => {
    expect(globalAction(ev('/'))).toBe('focus');
    expect(globalAction(ev('/', { target: { tagName: 'TEXTAREA' } }))).toBeUndefined();
    expect(globalAction(ev('?', { target: { tagName: 'INPUT' } }))).toBeUndefined();
  });
  it('every action is listed once and no shortcut is a browser-reserved combo', () => {
    const actions = SHORTCUTS.map((s) => s.action);
    expect(new Set(actions).size).toBe(actions.length);
    const reserved = ['Mod+N', 'Mod+T', 'Mod+W', 'Mod+Shift+N', 'Mod+Shift+T', 'Mod+Shift+W', 'Mod+Shift+Q', 'Mod+Q', 'Mod+R', 'Mod+Shift+R', 'Mod+L', 'Mod+Tab'];
    for (const s of SHORTCUTS) expect(reserved, s.keys).not.toContain(s.keys);
  });
});
