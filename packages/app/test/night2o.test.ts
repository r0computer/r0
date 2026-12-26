import { describe, it, expect } from 'vitest';
import { pastedAddress, REQUEST_LINK } from '../src/lib/pastedAddress.ts';
import { parseAddress } from '../src/lib/walletInsight.ts';
import { parseToken } from '../src/lib/tokenCheck.ts';
import { resolveRecipient } from '../src/lib/sendFunds.ts';

const A = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', R = '0x' + '5a'.repeat(20);
describe('NIGHT-2o: addresses as people paste them', () => {
  it('invisible characters, line breaks, QR links and explorer pages give the address inside', () => {
    for (const t of [`\u200b${A}\u200b`, `\u2066${A}\u2069`, `${A.slice(0, 22)}\n${A.slice(22)}`, `${A.slice(0, 10)} ${A.slice(10)}`, `\ufeff ${A} \n`,
      `ethereum:${A}`, `ethereum:${A}@8453`, `ethereum:pay-${A}@84532?value=1e15`, `https://basescan.org/address/${A}`, `https://etherscan.io/address/${A}#tokentxns`])
      expect(pastedAddress(t), JSON.stringify(t)).toBe(A);
  });
  it('a payment-request link is refused, not read as its token address', () => {
    expect(() => pastedAddress(`ethereum:${A}@8453/transfer?address=${R}&uint256=1e6`)).toThrow(REQUEST_LINK);
  });
  it('anything else is left for the caller to refuse; /token/ pages only for the token check', () => {
    expect(pastedAddress(' alice.base.eth\u200b ')).toBe('alice.base.eth');
    expect(pastedAddress(`0x12 34`)).toBe('0x12 34');
    expect(pastedAddress(`https://basescan.org/token/${A}`)).toBe(`https://basescan.org/token/${A}`);
    expect(pastedAddress(`https://basescan.org/token/${A}`, true)).toBe(A);
    expect(pastedAddress(`https://basescan.org/tx/0x${'ab'.repeat(32)}`)).toMatch(/^https/);
  });
  it('the wallet check, the token check and Send take them', async () => {
    expect(await parseAddress(`ethereum:${A}@8453`)).toBe(A);
    expect(await parseAddress(`${A}\u200b`)).toBe(A);
    await expect(parseAddress(`${A.replace("fC", "FC")}\u200b`)).rejects.toThrow(/checksum/); // still checked after cleaning
    expect(parseToken(`https://basescan.org/token/${A}`)).toBe(A);
    const r = await resolveRecipient(async () => [], `\u200b${R}`, []);
    expect(r.address).toBe(R);
    await expect(resolveRecipient(async () => [], `ethereum:${A}@8453/transfer?address=${R}`, [])).rejects.toThrow(/token, not the recipient.*Nothing was sent\./);
  });
});
