import { branchAt } from '../src/lib/chats.ts';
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

describe('U-branch', () => {
  const base = (): Chat => ({ ...chat(u('one'), a('1'), u('two'), a('2'), u('three'), a('3')), title: 'Trip', persona: { id: 'p', name: 'P', prompt: 'x' }, cacheSecret: 'c', saltSecret: 's' });
  it('takes what came before the message, with its own id and secrets; the original does not change', () => {
    const o = base(), before = JSON.stringify(o), b = branchAt(o, 2, ['Trip'], { id: 'f', name: 'Work' });
    expect(b.messages.map((m) => m.content)).toEqual(['one', '1']);
    expect(b).toMatchObject({ title: 'Trip (2)', model: o.model, persona: o.persona, startIn: { id: 'f', name: 'Work' } });
    for (const k of ['id', 'cacheSecret', 'saltSecret'] as const) expect(b[k]).not.toBe(o[k]);
    expect(JSON.stringify(o)).toBe(before);
  });
  it('numbers the title, and names a chat without earlier messages after its own first one', () => {
    expect(branchAt({ ...base(), title: 'Trip (2)' }, 2, ['Trip', 'Trip (2)', 'Trip (3)']).title).toBe('Trip (4)');
    expect(branchAt(base(), 0).title).toBe('New chat');
  });
  it('does not outlive the timer of the original, and stays incognito', () => {
    const o: Chat = { ...base(), ttl: '1h', createdAt: '2026-12-21T10:00:00.000Z' };
    expect(branchAt(o, 2)).toMatchObject({ ttl: '1h', createdAt: o.createdAt });
    expect(branchAt({ ...base(), incognito: true }, 2).incognito).toBe(true);
    expect(branchAt(base(), 2).incognito).toBeUndefined();
  });
  it('fills the box from any of the user\'s messages', () => {
    expect(editDraft(base(), 2)).toMatchObject({ index: 2, text: 'two' });
    expect(editDraft(base())).toMatchObject({ index: 4, text: 'three' });
    expect(editDraft(base(), 1)).toBeUndefined();
  });
});

describe('shortcuts', () => {
  const ev = (key: string, o: Partial<{ code: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; target: any }> = {}) =>
    ({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target: null, ...o });
  it('maps Mod to Ctrl or Cmd by platform', () => {
    expect(globalAction(ev('O', { ctrlKey: true, shiftKey: true }), false)).toBe('newChat');
    expect(globalAction(ev('O', { metaKey: true, shiftKey: true }), true)).toBe('newChat');
    expect(globalAction(ev('O', { ctrlKey: true, shiftKey: true }), true)).toBeUndefined();
    expect(display('Mod+Shift+O', true)).toBe('Cmd+Shift+O');
  });
  it('Mod shortcuts work on non-Latin layouts through the physical key', () => {
    expect(globalAction(ev('л', { code: 'KeyK', ctrlKey: true }), false)).toBe('search'); // Russian
    expect(globalAction(ev('Щ', { code: 'KeyO', ctrlKey: true, shiftKey: true }), false)).toBe('newChat');
    expect(globalAction(ev('Σ', { code: 'KeyS', ctrlKey: true, shiftKey: true }), false)).toBeUndefined(); // Greek, no S shortcut
    expect(globalAction(ev('ר', { code: 'KeyE', metaKey: true, shiftKey: true }), true)).toBe('regenerate'); // Hebrew on a Mac
    expect(globalAction(ev('ن', { code: 'KeyK', ctrlKey: true }), false)).toBe('search'); // Arabic
    // a Latin layout keeps its own letter: Dvorak's K sits on the US V key
    expect(globalAction(ev('k', { code: 'KeyV', ctrlKey: true }), false)).toBe('search');
    expect(globalAction(ev('v', { code: 'KeyK', ctrlKey: true }), false)).toBeUndefined();
    // no code (older events): the key alone, as before
    expect(globalAction(ev('л', { ctrlKey: true }), false)).toBeUndefined();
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
