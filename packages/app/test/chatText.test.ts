import { describe, it, expect } from 'vitest';
import { chatText, chatFileName } from '../src/lib/chatText.ts';
const at = '2026-12-21T10:00:00.000Z';
describe('U-export: a chat as Markdown', () => {
  it('holds the conversation, names attachments and searches, and leaves secrets and hidden characters out', () => {
    const t = chatText({ id: 'ab', title: 'Trip\nplan', model: 'm', createdAt: at, updatedAt: at, ttl: null, cacheSecret: 'CACHESECRET', saltSecret: 'SALTSECRET', persona: { id: 'p', name: 'P', prompt: 'Be brief.' }, messages: [
      { role: 'user', content: 'Hello', at, doc: { name: 'cv.pdf', chars: 3, text: 'DOCTEXT' } },
      { role: 'assistant', content: 'Hi\u{E0041} **there**', at, model: 'm', verify: { state: 'verified', summary: '', verifiedAt: at, provider: 'x' }, search: { queries: [{ asked: 'a b@c.d', sent: 'a', ok: true }], sources: [{ url: 'https://x.example/', title: '' }] }, alt: { role: 'assistant', content: 'Other', at, model: 'n' } },
      { role: 'assistant', content: 'part', at, model: 'm', stopped: true },
    ] } as any, (x) => `Model ${x}`, new Date(at));
    expect(t).toMatch(/^# Trip plan\n\n\*Saved from r0 on 2026-12-21 10:00 UTC\. This file is not encrypted\.\*/);
    for (const x of ['Be brief.', '## You', 'Hello', 'cv.pdf', '## Answer: Model m', 'enclave verified by this device', 'Hi **there**', 'Searched the web for: "a"', '<https://x.example/>', '## Second answer: Model n', 'Stopped before the end']) expect(t).toContain(x);
    expect(t).not.toMatch(/DOCTEXT|SECRET|b@c\.d|\u{E0041}/u);
  });
  it('file names: any script, nothing a file system refuses', () => {
    expect(chatFileName('Çay & şeker: 2/3?')).toBe('Çay-şeker-2-3.md');
    expect(chatFileName('../../etc')).toBe('etc.md');
    expect(chatFileName('???')).toBe('chat.md');
    expect(chatFileName('😀'.repeat(50) + 'a'.repeat(80))).toBe('a'.repeat(40) + '.md');
  });
});
