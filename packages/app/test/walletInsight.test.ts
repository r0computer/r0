// W1: wallet insight report built on the device from read-only chain data.
import { describe, it, expect } from 'vitest';
import { parseAddress, gatherInsight, insightText, insightSummary, formatUnits, APPROVAL_TOPIC, TOKENS, type Reader, type Call } from '../src/lib/walletInsight.ts';
import { scan } from '../src/lib/promptGuard.ts';
import { findInstructions } from '../src/lib/docInstructions.ts';

const OWNER = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const pad = (a: string) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const ROUTER = '0x' + 'aa'.repeat(20), PHISH = '0x' + 'bb'.repeat(20), ODD = '0x' + 'dd'.repeat(20);
const DAI = TOKENS.base[3].address.toLowerCase();
const USDC = TOKENS.base[0].address.toLowerCase();
const MAX = '0x' + 'f'.repeat(64);

/** A small fake Base: 1.5 ETH, 250 USDC, an unlimited USDC approval to a router contract, a USDC approval to a plain
 *  address, a revoked DAI approval, and a log of an unlisted token (ignored). Ethereum does not answer. */
function fakeChain(): { read: Reader; calls: { chain: string; calls: Call[] }[] } {
  const calls: { chain: string; calls: Call[] }[] = [];
  const read: Reader = async (chain, cs) => {
    calls.push({ chain, calls: cs });
    if (chain === 'ethereum') throw new Error('the relay answered 502');
    return cs.map((c) => {
      const p = c.params as any[];
      switch (c.method) {
        case 'eth_blockNumber': return { result: '0x' + (30_000_000).toString(16) };
        case 'eth_getBalance': return { result: '0x' + (15n * 10n ** 17n).toString(16) };
        case 'eth_getTransactionCount': return { result: '0x2a' };
        case 'eth_getCode': return { result: [ROUTER].includes(String(p[0]).toLowerCase()) ? '0x6080' : '0x' };
        case 'eth_getLogs': {
          if (p[0].toBlock !== '0x' + (30_000_000).toString(16)) return { result: [] };
          if (!Array.isArray(p[0].address) || p[0].address.length !== TOKENS.base.length) return { error: 'expected the token list' };
          if (p[0].topics[1] !== pad(OWNER)) return { result: [] };
          return { result: [
            { address: USDC, blockNumber: '0x10', topics: [APPROVAL_TOPIC, pad(OWNER), pad(ROUTER)] },
            { address: USDC, blockNumber: '0x11', topics: [APPROVAL_TOPIC, pad(OWNER), pad(PHISH)] },
            { address: DAI, blockNumber: '0x13', topics: [APPROVAL_TOPIC, pad(OWNER), pad(ROUTER)] },
            { address: ODD, blockNumber: '0x14', topics: [APPROVAL_TOPIC, pad(OWNER), pad(ROUTER)] }, // not a listed token: ignored
          ] };
        }
        case 'eth_call': {
          const { to, data } = p[0];
          if (data.startsWith('0x70a08231')) return { result: to.toLowerCase() === USDC ? '0x' + (250_000_000).toString(16) : '0x' };
          if (data.startsWith('0xdd62ed3e')) {
            const spender = '0x' + data.slice(-40);
            if (to.toLowerCase() === DAI) return { result: '0x0' }; // revoked
            return { result: spender === ROUTER ? MAX : '0x' + (5_000_000).toString(16) };
          }
          return { error: 'unexpected' };
        }
      }
      return { error: 'unexpected method' };
    });
  };
  return { read, calls };
}

describe('wallet insight (W1)', () => {
  it('checks addresses and their checksum', async () => {
    expect(await parseAddress(' ' + OWNER.toLowerCase() + ' ')).toBe(OWNER);
    expect(await parseAddress(OWNER)).toBe(OWNER);
    await expect(parseAddress(OWNER.replace('d8dA', 'd8DA'))).rejects.toThrow(/checksum/);
    await expect(parseAddress('vitalik.eth')).rejects.toThrow(/0x followed by 40/);
    await expect(parseAddress('0x1234')).rejects.toThrow();
  });

  it('formats amounts without rounding up', () => {
    expect(formatUnits(1_234_567_890n, 6)).toBe('1,234.56789');
    expect(formatUnits(15n * 10n ** 17n, 18)).toBe('1.5');
    expect(formatUnits(1n, 18)).toBe('<0.000001');
    expect(formatUnits(0n, 18)).toBe('0');
  });

  it('builds the report: balances, current approvals, local flags; a chain that fails is said, not hidden', async () => {
    const { read, calls } = fakeChain();
    const x = await gatherInsight(read, OWNER);
    const base = x.chains.find((c) => c.chain === 'base')!;
    expect(base.ok).toBe(true);
    expect(base.nonce).toBe(42n);
    expect(base.tokens).toEqual([{ symbol: 'USDC', amount: 250_000_000n, decimals: 6 }]);
    expect(base.approvals).toHaveLength(3);
    expect(base.approvalsSearched).toBe(8);
    expect(x.chains.find((c) => c.chain === 'ethereum')!.ok).toBe(false);
    // Only read methods were ever asked for
    expect(new Set(calls.flatMap((c) => c.calls.map((y) => y.method)))).toEqual(new Set(['eth_blockNumber', 'eth_getBalance', 'eth_getTransactionCount', 'eth_getCode', 'eth_call', 'eth_getLogs']));
    const t = insightText(x);
    expect(t).toContain('ETH balance: 1.5 ETH');
    expect(t).toContain('Token balances: 250 USDC');
    expect(t).toContain('Transactions sent (nonce): 42');
    expect(t).toMatch(/USDC \(0x8335[^\n]*-> spender 0xaaaa[^\n]*\(contract\): still active, unlimited/);
    expect(t).toMatch(/-> spender 0xbbbb[^\n]*\(plain address\): still active, 5 USDC/);
    expect(t).toMatch(/DAI \(0x50c5[^\n]*no longer active/);
    expect(t).not.toContain('0xdddd');
    expect(t).toContain('in the last 400,000 blocks (about 9 days)');
    expect(t).toContain('## Ethereum (mainnet)\nNot read: the relay answered 502.');
    expect(x.risks.some((r) => r.includes('0xbbbb') && r.includes('plain address'))).toBe(true);
    expect(x.risks.some((r) => r.includes('unlimited USDC'))).toBe(true);
    expect(x.risks.filter((r) => r.includes('DAI'))).toEqual([]); // revoked: not flagged
    expect(insightSummary(x)).toBe('Base · 2 active approvals found · 2 flags');
  });

  it('the report holds no instructions for the model and no secret-looking value besides addresses', async () => {
    const t = insightText(await gatherInsight(fakeChain().read, OWNER));
    expect(findInstructions(t).total).toBe(0);
    expect(scan(t).filter((f) => f.kind !== 'wallet')).toEqual([]);
  });

  it('names an EIP-7702 delegation instead of calling the account a contract', async () => {
    const DEL = '0x' + 'ee'.repeat(20);
    const { read } = fakeChain();
    const r2: Reader = async (chain, cs) => { const out = await read(chain, cs); return out.map((o, i) => (cs[i].method === 'eth_getCode' && (cs[i].params as any[])[0] === OWNER ? { result: '0xef0100' + 'ee'.repeat(20) } : o)); };
    const x = await gatherInsight(r2, OWNER, ['base']);
    expect(x.chains[0].delegate).toBe(DEL);
    expect(x.chains[0].isContract).toBeFalsy();
    expect(insightText(x)).toContain(`plain key account (EOA) with an EIP-7702 delegation to ${DEL}`);
    expect(x.risks.some((r) => r.includes('EIP-7702') && r.includes('0xeeee'))).toBe(true);
  });

  it('log searches never exceed the gateway limits (50,000 blocks, 20 addresses, 60 calls)', async () => {
    const { read, calls } = fakeChain();
    await gatherInsight(read, OWNER);
    for (const c of calls) {
      expect(c.calls.length).toBeLessThanOrEqual(60);
      for (const y of c.calls.filter((y) => y.method === 'eth_getLogs')) {
        const f = (y.params as any[])[0];
        expect(BigInt(f.toBlock) - BigInt(f.fromBlock)).toBe(c.chain === 'base' ? 49_999n : 9_999n);
        expect(f.address.length).toBeLessThanOrEqual(20);
      }
    }
  });
});
