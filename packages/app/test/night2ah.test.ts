// NIGHT-2ah: address poisoning in the wallet report. A scammer sends 0 (or a speck of) USDC from, or makes a
// zero-value transferFrom to, an address that starts and ends like one the user really pays, so that the next time
// the user copies "the address from last time" out of the history, they copy the scammer's. The report listed
// these lines like any other transfer and flagged nothing.
import { describe, it, expect } from 'vitest';
import { risksOf, insightText, addImitations, type ChainReport, type Insight } from '../src/lib/walletInsight.ts';

const OWNER = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const REAL = '0x1234567890abcdef1234567890abcdef1234abcd'; // a friend the user pays
const FAKE = '0x1234ffffffffffffffffffffffffffffffffabcd'; // same first 4 and last 4 characters
const OTHER = '0x9999999999999999999999999999999999990000';
const usdc = { tokenName: 'USDC', decimals: 6 };

function chain(activity: ChainReport['activity']): ChainReport {
  return { chain: 'base', ok: true, block: 30_000_000n, native: 0n, nonce: 3n, isContract: false, tokens: [], unread: [], approvals: [], approvalsSearched: 10, approvalsPartial: false, activity, activityBlocks: 500_000 };
}
const report = (c: ChainReport): Insight => ({ address: OWNER, readAt: '2026-12-28T12:00:00.000Z', chains: [c], risks: risksOf([c]) });

describe('NIGHT-2ah: address poisoning in the wallet report', () => {
  it('flags two look-alike addresses in the history, with both written in full', () => {
    const c = chain([
      { dir: 'out', ...usdc, amount: 0n, other: FAKE, block: 29_999_900n },
      { dir: 'out', ...usdc, amount: 25_000_000n, other: REAL, block: 29_999_000n },
    ]);
    const x = report(c);
    const hit = x.risks.find((r) => r.includes('look alike'));
    expect(hit).toBeDefined();
    expect(hit).toContain(FAKE);
    expect(hit).toContain(REAL);
    expect(hit).toMatch(/never copy an address from your transaction history/i);
    const t = insightText(x);
    expect(t).toMatch(new RegExp(`sent 0 USDC to ${FAKE}[^\\n]*LOOK-ALIKE`));
    expect(t).toMatch(new RegExp(`sent 25 USDC to ${REAL}[^\\n]*LOOK-ALIKE`));
  });

  it('flags a transfer of nothing as a known scam trick, also without a look-alike in view', () => {
    const x = report(chain([{ dir: 'in', ...usdc, amount: 0n, other: FAKE, block: 29_999_900n }]));
    expect(x.risks.some((r) => /0 USDC/.test(r) && /address poisoning/.test(r) && r.includes(FAKE))).toBe(true);
    expect(insightText(x)).toMatch(/received 0 USDC from 0x1234ffff[^\n]*nothing moved/);
  });

  it('flags a history address that imitates a saved one', async () => {
    const x = report(chain([{ dir: 'in', ...usdc, amount: 1n, other: FAKE, block: 29_999_900n }]));
    await addImitations(x, [{ address: REAL, label: 'Ali' }]);
    expect(x.risks.some((r) => r.includes(FAKE) && r.includes('"Ali"'))).toBe(true);
  });

  it('says nothing about ordinary transfers', () => {
    const x = report(chain([
      { dir: 'out', ...usdc, amount: 5_000_000n, other: REAL, block: 29_999_900n },
      { dir: 'in', ...usdc, amount: 7_000_000n, other: OTHER, block: 29_999_000n },
      { dir: 'out', ...usdc, amount: 1_000_000n, other: REAL, block: 29_998_000n },
    ]));
    expect(x.risks).toEqual([]);
    expect(insightText(x)).not.toMatch(/LOOK-ALIKE|nothing moved/);
  });
});

// NIGHT-2ai: NFT permissions (setApprovalForAll) are not searched (the public node refuses a search without a
// contract); the report says so instead of an empty list that reads as "nothing can take my NFTs".
describe('NIGHT-2ai: NFT permissions are named as not checked', () => {
  it('the report says NFT approve-all permissions were not checked, for each chain read', () => {
    const t = insightText(report(chain([])));
    expect(t).toMatch(/Not checked: NFT permissions \(approve all[^\n]*approval checker you trust/);
  });
});

// NIGHT-2aj: the same poisoning with a speck of real USDC received instead of 0.
describe('NIGHT-2aj: a speck of a token received is flagged', () => {
  it('0.000001 USDC in from an address is flagged, with the address in full', () => {
    const x = report(chain([{ dir: 'in', ...usdc, amount: 1n, other: FAKE, block: 29_999_900n }]));
    expect(x.risks.some((r) => r.includes('0.000001 USDC') && r.includes(FAKE) && /address poisoning/.test(r))).toBe(true);
    expect(insightText(x)).toMatch(/received 0\.000001 USDC from 0x1234ffff[^\n]*a speck/);
  });
  it('ordinary small payments and tiny amounts sent out are not flagged', () => {
    const x = report(chain([
      { dir: 'in', ...usdc, amount: 10_000n, other: OTHER, block: 29_999_900n }, // 0.01 USDC
      { dir: 'out', ...usdc, amount: 1n, other: REAL, block: 29_999_800n },
      { dir: 'in', tokenName: 'WETH', decimals: 18, amount: 10n ** 13n, other: OTHER, block: 29_999_700n }, // 0.00001 ETH
    ]));
    expect(x.risks).toEqual([]);
  });
  it('a speck of WETH or cbBTC counts too', () => {
    const x = report(chain([
      { dir: 'in', tokenName: 'WETH', decimals: 18, amount: 10n ** 9n, other: FAKE, block: 29_999_900n },
      { dir: 'in', tokenName: 'cbBTC', decimals: 8, amount: 1n, other: OTHER, block: 29_999_800n },
    ]));
    expect(x.risks.filter((r) => /a speck|received only/.test(r))).toHaveLength(2);
  });
});
