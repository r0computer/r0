// NIGHT-2n: recovery phrases as people write them down import as typed; a typo names the word by position.
import { describe, expect, it } from 'vitest';
import { normPhrase, looksLikePhrase, keyFromPhrase } from '../src/lib/wallet.ts';

const P = 'test test test test test test test test test test test junk'; // the well-known public test phrase
const KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

describe('NIGHT-2n recovery phrase import', () => {
  it('numbered, comma separated, on several lines, in capitals: the same phrase', async () => {
    const forms = [
      P.split(' ').map((w, i) => `${i + 1}. ${w}`).join('\n'),
      P.split(' ').map((w, i) => `${i + 1}) ${w}`).join(' '),
      P.split(' ').map((w, i) => `${i + 1}:${w}`).join('  '),
      P.split(' ').join(', '),
      P.toUpperCase().split(' ').join('\n\n'),
    ];
    for (const f of forms) { expect(normPhrase(f), f).toBe(P); expect(looksLikePhrase(f)).toBe(true); expect(await keyFromPhrase(f)).toBe(KEY); }
  });
  it('a private key is still not taken for a phrase', () => {
    expect(looksLikePhrase(KEY)).toBe(false);
    expect(looksLikePhrase(KEY.slice(2))).toBe(false);
  });
  it('a typo names the word; several name their positions; all known but wrong says order', async () => {
    await expect(keyFromPhrase(P.replace(/junk$/, 'junc'))).rejects.toThrow('Word 12 ("junc") is not a recovery-phrase word: check its spelling.');
    await expect(keyFromPhrase('tset ' + P.split(' ').slice(1, 11).join(' ') + ' jnuk')).rejects.toThrow('Words 1, 12 are not recovery-phrase words: check their spelling.');
    await expect(keyFromPhrase(Array(12).fill('test').join(' '))).rejects.toThrow(/together they do not form a valid phrase: check the order/);
    await expect(keyFromPhrase(P + ' test')).rejects.toThrow('A recovery phrase has 12, 15, 18, 21 or 24 words.');
  });
});
