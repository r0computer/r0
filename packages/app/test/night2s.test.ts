// NIGHT-2s: send names with look-alike letters from other alphabets are named, not followed.
import { describe, it, expect } from 'vitest';
import { resolveRecipient } from '../src/lib/sendFunds.ts';

const never = (async () => { throw new Error('no chain read expected'); }) as any;
describe('NIGHT-2s: non-ASCII characters in a send name', () => {
  it('names a Cyrillic look-alike with its code point and reads nothing', async () => {
    await expect(resolveRecipient(never, 'vit\u0430lik.eth', [])).rejects.toThrow('vit\u0430lik.eth has a character r0 does not send to names with: "\u0430" (U+0430). Letters from other alphabets can look exactly like a-z, so the name may belong to someone else. Nothing was sent.');
  });
  it('lists several, and covers Basenames and emoji names', async () => {
    await expect(resolveRecipient(never, 'p\u0430yp\u0430l.base.eth', [])).rejects.toThrow(/has a character .*"\u0430" \(U\+0430\)\./);
    await expect(resolveRecipient(never, '\u{1F525}\u00e9.eth', [])).rejects.toThrow(/has characters .*"\u{1F525}" \(U\+1F525\), "\u00e9" \(U\+00E9\)/u);
  });
  it('anything else keeps the plain hint', async () => {
    for (const t of ['bob', 'my name.eth', 'hello world', '0x12'])
      await expect(resolveRecipient(never, t, [])).rejects.toThrow(/^Type a full address \(0x and 40 characters\)/);
  });
});
