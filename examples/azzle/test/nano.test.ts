// AZZLE-ex (7): the Nano submit is only prepared: exact-bond approval (never unlimited), calldata, amounts; no signing.
import { describe, it, expect } from 'vitest';
import { decodeFunctionData, parseAbi, maxUint256 } from 'viem';
import { parseTaskId, prepareSubmit, type NanoTask } from '../src/nano.ts';

const T: NanoTask = { id: 'v2:nano:30', localId: 30n, poster: '0x00000000000000000000000000000000000000aa', amount: 20000n, bond: 2000n, submitDeadline: Math.floor(Date.now() / 1000) + 3600, status: 1, submissions: 0, alreadySubmitted: false, scope: 'x',
  bountyMode: '0x9126607F88Bb3F08Ed2448DC935D7f3451F6373f', usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' };
const W = '0x00000000000000000000000000000000000000b1';
const fake = (allowance: bigint, usdc: bigint, eth: bigint) => ({
  readContract: async ({ functionName }: any) => (functionName === 'allowance' ? allowance : usdc),
  getBalance: async () => eth, estimateFeesPerGas: async () => ({ maxFeePerGas: 10_000_000n }),
  call: async () => ({}), estimateGas: async () => 50_000n,
}) as any;
const H = ('0x' + '11'.repeat(32)) as `0x${string}`;

describe('AZZLE-ex: Nano submit, prepared only', () => {
  it('task ids', () => {
    expect(parseTaskId('v2:nano:30')).toBe(30n);
    for (const bad of ['v2:standard:3', 'v2:nano:0', 'v2:30', ' v2:nano:3']) expect(() => parseTaskId(bad)).toThrow();
  });
  it('approves exactly the bond, then submits the workHash; reports what is missing', async () => {
    const p = await prepareSubmit(fake(0n, 1000n, 0n), T, W, H);
    expect(p.transactions.map((t) => t.step)).toEqual(['approve-usdc-bond', 'submit']);
    const a = decodeFunctionData({ abi: parseAbi(['function approve(address,uint256)']), data: p.transactions[0].data });
    expect(a.args).toEqual([T.bountyMode, 2000n]);
    expect(a.args[1]).not.toBe(maxUint256);
    const s = decodeFunctionData({ abi: parseAbi(['function submit(uint256,bytes32)']), data: p.transactions[1].data });
    expect(s.args).toEqual([30n, H]);
    expect(p.needs.usdc).toMatchObject({ raw: '2000', short: '0.001' });
    expect(BigInt(p.needs.eth.raw)).toBe(((50_000n + 250_000n) * 10_000_000n * 3n) / 2n);
    expect(p.signed).toBe(false);
  });
  it('no approval when the allowance covers the bond; a bad hash is refused', async () => {
    const p = await prepareSubmit(fake(2000n, 5000n, 10n ** 18n), T, W, H);
    expect(p.transactions.map((t) => t.step)).toEqual(['submit']);
    expect(p.needs.eth.short).toBe('0');
    await expect(prepareSubmit(fake(0n, 0n, 0n), T, W, '0x12' as any)).rejects.toThrow(/workHash/);
  });
});
