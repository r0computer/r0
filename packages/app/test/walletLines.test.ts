// K1-wen (2): the trade card's wallet text: two short lines, the rest under "How this works".
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createShort, CREATE_HOW } from '../src/lib/baseAccount.ts';

describe('K1-wen: wallet lines on the trade card', () => {
  it('two short lines, Face ID only on Apple devices', () => {
    expect(createShort(true)).toEqual(['Face ID opens a Base Account.', 'Coinbase runs it, r0 never has the key.']);
    expect(createShort(false)).toEqual(['A passkey opens a Base Account.', 'Coinbase runs it, r0 never has the key.']);
  });
  it('"How this works" says what happens when the passkey is lost, and who sees what', () => {
    const t = CREATE_HOW.join(' ');
    expect(t).toMatch(/If you lose the passkey and its sync, you lose access to this wallet and what is in it/);
    expect(t).toMatch(/r0 cannot restore it, because r0 never has the key/);
    expect(t).toMatch(/synced by your iCloud or Google account/);
    expect(t).toMatch(/Coinbase sees this wallet, and its window sees your IP address/);
    expect(t).not.toMatch(/->|[çğışöüÇĞİŞÖÜ]/);
  });
  it('the trade card shows an arrow sign, not "->"', () => {
    for (const f of ['../src/ui/Swap.tsx', '../src/ui/WalletLines.tsx'])
      expect(readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\/\/.*|\/\*[\s\S]*?\*\//g, ''), f).not.toMatch(/'->'|\s->\s/);
  });
});
