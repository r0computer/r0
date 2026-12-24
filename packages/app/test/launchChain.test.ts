// LCARD: the chain side of a launch card against a small fake Base: creation search, the plan's wallet, plan vs chain.
import { describe, it, expect } from 'vitest';
import { encodeFunctionResult, parseAbi, decodeFunctionData, type Hex } from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { findCreation, readToken, signedByPlanWallet, walletRole, compareLines, timeLine, WINDOW_BLOCKS, type ChainFacts } from '../src/lib/launchChain.ts';
import { signText, NOTHING_PROMISED, type Plan } from '../../attest/src/launchCard.ts';
import type { Reader } from '../src/lib/walletInsight.ts';

const ABI = parseAbi([
  'function name() view returns (string)', 'function symbol() view returns (string)', 'function decimals() view returns (uint8)',
  'function totalSupply() view returns (uint256)', 'function balanceOf(address) view returns (uint256)', 'function owner() view returns (address)',
  'function admin() view returns (address)', 'function originalAdmin() view returns (address)', 'function imageUrl() view returns (string)',
  'function image() view returns (string)', 'function metadata() view returns (string)', 'function contractURI() view returns (string)',
  'function isValidSignature(bytes32,bytes) view returns (bytes4)',
]);
const creator = privateKeyToAccount(generatePrivateKey()), other = privateKeyToAccount(generatePrivateKey());
const W = creator.address.toLowerCase(), LOCK = '0x' + '2'.repeat(40), TOKEN = '0x' + 'ab'.repeat(20);
const HEAD = 30_000_000, BORN = 29_999_123, T0 = 1_800_000_000;
const E18 = 10n ** 18n;
const plan: Plan = { v: 2, wallet: W, image: 'ipfs://bafyharbor', links: ['https://harbor.example'], shareAt: [W, LOCK], lockAt: LOCK, promises: NOTHING_PROMISED,
  name: { chosen: { name: 'Harbor Light', ticker: 'HARB' } }, about: { chosen: 'A harbour token.' }, picture: { chosen: 'A lighthouse.' },
  share: { chosen: 10 }, lock: { chosen: { percent: 8, months: 24 } }, fees: { chosen: 'Half to grants.' } };

interface World { born?: number; deployer?: string; name?: string; image?: string; meta?: string; bal?: Record<string, bigint>; owner?: string; archiveFrom?: number; noLogs?: boolean }
function fakeBase(w: World = {}): { read: Reader; calls: string[] } {
  const calls: string[] = [];
  const born = w.born ?? BORN;
  const res = (fn: string, v: unknown) => encodeFunctionResult({ abi: ABI, functionName: fn as any, result: v as any });
  const read: Reader = async (_chain, cs) => cs.map(({ method, params }) => {
    calls.push(method);
    const p = params as any[];
    switch (method) {
      case 'eth_blockNumber': return { result: '0x' + HEAD.toString(16) };
      case 'eth_getBlockByNumber': return { result: { number: p[0], timestamp: '0x' + (T0 + 2 * Number(p[0])).toString(16) } };
      case 'eth_getCode': {
        const b = p[1] === 'latest' ? HEAD : Number(p[1]);
        if (w.archiveFrom !== undefined && b < w.archiveFrom) return { error: 'Archive requests require a personal token' };
        if (p[0].toLowerCase() === TOKEN) return { result: b >= born ? '0x6080' : '0x' };
        return { result: '0x' };
      }
      case 'eth_getLogs': return { result: w.noLogs || Number(p[0].fromBlock) !== born ? [] : [{ transactionHash: '0x' + 'cd'.repeat(32) }] };
      case 'eth_getTransactionByHash': return { result: { from: w.deployer ?? W } };
      case 'eth_call': {
        const { functionName, args } = decodeFunctionData({ abi: ABI, data: p[0].data as Hex });
        switch (functionName) {
          case 'name': return { result: res('name', w.name ?? 'Harbor Light') };
          case 'symbol': return { result: res('symbol', 'HARB') };
          case 'decimals': return { result: res('decimals', 18) };
          case 'totalSupply': return { result: res('totalSupply', 1_000_000n * E18) };
          case 'balanceOf': return { result: res('balanceOf', (w.bal ?? { [W]: 20_000n * E18, [LOCK]: 80_000n * E18 })[String(args![0]).toLowerCase()] ?? 0n) };
          case 'owner': return w.owner ? { result: res('owner', w.owner) } : { result: '0x' };
          case 'imageUrl': return { result: res('imageUrl', w.image ?? 'ipfs://bafyharbor') };
          case 'metadata': return { result: res('metadata', w.meta ?? JSON.stringify({ description: 'x', socialMediaUrls: [{ platform: 'web', url: 'https://harbor.example/' }], auditUrls: ['https://app.r0.computer/#/lc/abc'] })) };
          default: return { result: '0x' }; // no such getter
        }
      }
      default: return { error: 'method not allowed' };
    }
  });
  return { read, calls };
}

describe('launch card chain reads', () => {
  it('finds the creation block, its time and the deployer in a few rounds', async () => {
    const { read, calls } = fakeBase();
    const c = await findCreation(read, TOKEN, HEAD);
    expect(c).toEqual({ block: BORN, time: T0 + 2 * BORN, deployer: W });
    expect(calls.filter((m) => m === 'eth_getCode').length).toBeLessThan(80);
  });
  it('says "existed before" for a token older than the window, and fails on archive errors instead of guessing', async () => {
    const old = fakeBase({ born: HEAD - WINDOW_BLOCKS - 5 });
    expect(await findCreation(old.read, TOKEN, HEAD)).toEqual({ before: T0 + 2 * (HEAD - WINDOW_BLOCKS) });
    const cut = fakeBase({ archiveFrom: HEAD - 1000 });
    await expect(findCreation(cut.read, TOKEN, HEAD)).rejects.toThrow(/Archive/);
  });
  it('compares an honest token with its plan', async () => {
    const f = await readToken(fakeBase().read, TOKEN, plan);
    const lines = compareLines(plan, f, new Date('2027-01-10T00:00:00Z'));
    expect(lines.map((l) => [l.label, l.state])).toEqual([
      ['Name', 'as planned'], ['Ticker', 'as planned'], ['Picture', 'as planned'], ['Links', 'as planned'],
      ['Creator share', 'as planned'], ['Lock', 'as planned'], ['Fee split', 'unknown'],
    ]);
    expect(lines.find((l) => l.label === 'Lock')!.source).toMatch(/rules are not read/);
    expect(walletRole(plan, f)).toBe('deployed the token');
    expect(timeLine('2026-12-24T10:00:00Z', f).status).toBe(Date.parse('2026-12-24T10:00:00Z') / 1000 < T0 + 2 * BORN ? 'pass' : 'fail');
  });
  it('shows changes and never guesses what it cannot read', async () => {
    const f = await readToken(fakeBase({ name: 'Harbor Light\u202e v2', image: 'https://other.example/pic.png', meta: 'not json', bal: { [W]: 0n, [LOCK]: 10_000n * E18 } }).read, TOKEN, plan);
    const by = Object.fromEntries(compareLines(plan, f, new Date('2027-01-10T00:00:00Z')).map((l) => [l.label, l]));
    expect(by.Name.chain).toBe('Harbor Light v2'); // the bidi override is removed before it is shown
    expect(by.Name.state).toBe('changed');
    expect(by.Picture.state).toBe('changed');
    expect(by.Links.state).toBe('unknown'); // metadata that is not JSON: no links read
    expect(by['Creator share'].chain).toBe('1% there now');
    expect(by['Creator share'].state).toBe('changed');
    expect(by.Lock.state).toBe('changed');
    // the lock end counts from the token's creation (fake chain: year 2028)
    const after = compareLines({ ...plan, lock: { chosen: { percent: 8, months: 1 } } }, f, new Date('2031-01-10T00:00:00Z')).find((l) => l.label === 'Lock')!;
    expect(after.state).toBe('unknown');
    expect(after.chain).toMatch(/lock time ended 2029-/);
    // words to buyers are never compared with the chain
    expect(compareLines({ ...plan, promises: 'Monthly updates.' }, f).at(-1)).toMatchObject({ label: 'What buyers were told', state: 'unknown' });
    // no address named: the launch wallet holds the share
    const w = compareLines({ ...plan, shareAt: [], lockAt: undefined, lock: { chosen: { percent: 0, months: 0 } } }, f);
    expect(w.find((l) => l.label === 'Creator share')).toMatchObject({ chain: '0% there now', state: 'changed' });
    expect(w.find((l) => l.label === 'Lock')).toBeUndefined();
  });
  it('accepts only a signature from the plan wallet, and that wallet only if it deployed or administers the token', async () => {
    const rh = '0x' + 'ee'.repeat(32);
    const good = await creator.signMessage({ message: signText(TOKEN, rh) });
    const { read } = fakeBase();
    expect((await signedByPlanWallet(read, plan, TOKEN, rh, good)).ok).toBe(true);
    // someone else's wallet, another token, another plan receipt
    expect((await signedByPlanWallet(read, plan, TOKEN, rh, await other.signMessage({ message: signText(TOKEN, rh) }))).ok).toBe(false);
    expect((await signedByPlanWallet(read, plan, '0x' + 'cc'.repeat(20), rh, good)).ok).toBe(false);
    expect((await signedByPlanWallet(read, plan, TOKEN, '0x' + 'ef'.repeat(32), good)).ok).toBe(false);
    // the plan's wallet neither deployed the token nor is named by it: someone else's token
    const f = await readToken(fakeBase({ deployer: other.address.toLowerCase() }).read, TOKEN, plan);
    expect(walletRole(plan, f)).toBeUndefined();
    const g = await readToken(fakeBase({ deployer: other.address.toLowerCase(), owner: creator.address }).read, TOKEN, plan);
    expect(walletRole(plan, g)).toBe("is named by the token's owner()");
  });
  it('says "made after launch" when the plan is younger than the token', async () => {
    const f = { code: true, created: { block: BORN, time: Date.parse('2026-12-20T00:00:00Z') / 1000 } } as ChainFacts;
    expect(timeLine('2026-12-24T10:00:00Z', f)).toMatchObject({ status: 'fail', detail: expect.stringMatching(/^made after launch/) });
    expect(timeLine('2026-12-19T10:00:00Z', f).status).toBe('pass');
    expect(timeLine('2026-12-19T10:00:00Z', { code: false } as ChainFacts).status).toBe('fail');
    expect(timeLine('2026-12-19T10:00:00Z', { code: true, created: { before: 1 } } as ChainFacts).detail).toMatch(/^made after launch/);
  });
});
