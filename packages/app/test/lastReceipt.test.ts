// U-starter: the local card finds the newest answer with a receipt, including compare-mode second answers.
import { describe, it, expect } from 'vitest';
import { findLastReceipt } from '../src/lib/lastReceipt.ts';
import type { Chat, Msg } from '../src/lib/chats.ts';

const rc = (h: string) => ({ receiptHash: h }) as any;
const a = (at: string, receipt?: any, alt?: Msg): Msg => ({ role: 'assistant', content: 'x', at, model: 'm', receipt, alt });
const chat = (title: string, messages: Msg[]): Chat => ({ id: title, title, model: 'm', createdAt: '', updatedAt: '', ttl: null, messages });

describe('findLastReceipt', () => {
  it('none when no answer has a receipt', () => {
    expect(findLastReceipt([chat('a', [{ role: 'user', content: 'q', at: '2026-12-20T10:00:00Z' }, a('2026-12-20T10:00:01Z')])])).toBeUndefined();
  });
  it('newest across chats, compare answers included', () => {
    const r = findLastReceipt([
      chat('old', [a('2026-12-19T10:00:00Z', rc('1'))]),
      chat('cmp', [a('2026-12-20T09:00:00Z', rc('2'), a('2026-12-20T09:00:02Z', rc('3')))]),
      chat('none', [a('2026-12-21T00:00:00Z')]),
    ]);
    expect(r?.msg.receipt?.receiptHash).toBe('3');
    expect(r?.chatTitle).toBe('cmp');
  });
});
