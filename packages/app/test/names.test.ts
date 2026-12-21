// W4: Basename / ENS names, verified both ways, read through the relay reader.
import { describe, it, expect, beforeEach } from 'vitest';
import { encodeFunctionResult, decodeFunctionData, namehash, parseAbi } from 'viem';
import { lookupNames, clearNameCache, REGISTRY, NAME_RE } from '../src/lib/names.ts';
import type { Reader, Call } from '../src/lib/walletInsight.ts';

const ABI = parseAbi(['function resolver(bytes32) view returns (address)', 'function name(bytes32) view returns (string)', 'function addr(bytes32) view returns (address)']);
const RESOLVER = '0x' + 'cc'.repeat(20);
const ZERO = '0x' + '00'.repeat(20);
const ALICE = '0x' + 'a1'.repeat(20), SCAM = '0x' + '5c'.repeat(20), BOB = '0x' + 'b0'.repeat(20), HOMO = '0x' + '77'.repeat(20);

/** A tiny registry per chain: reverse records (address -> name) and forward records (name -> address). */
function fake(chains: Record<string, { rev: Record<string, string>; fwd: Record<string, string> }>, fail?: string) {
  const calls: { chain: string; calls: Call[] }[] = [];
  const read: Reader = async (chain, cs) => {
    calls.push({ chain, calls: cs });
    if (chain === fail) throw new Error('relay 502');
    const db = chains[chain] ?? { rev: {}, fwd: {} };
    const nodes = new Map<string, { kind: 'rev'; a: string } | { kind: 'fwd'; n: string }>();
    for (const a of Object.keys(db.rev)) nodes.set(namehash(`${a.slice(2)}.${REGISTRY[chain as 'base'].reverse}`), { kind: 'rev', a });
    for (const n of Object.keys(db.fwd)) nodes.set(namehash(n), { kind: 'fwd', n });
    return cs.map((c) => {
      const { to, data } = (c.params as any)[0];
      const d = decodeFunctionData({ abi: ABI, data });
      const x = nodes.get(d.args![0] as string);
      if (d.functionName === 'resolver') {
        expect(to.toLowerCase()).toBe(REGISTRY[chain as 'base'].registry.toLowerCase());
        return { result: encodeFunctionResult({ abi: ABI, functionName: "resolver", result: (x ? RESOLVER : ZERO) as `0x${string}` }) };
      }
      expect(to.toLowerCase()).toBe(RESOLVER);
      if (d.functionName === 'name') return x?.kind === 'rev' ? { result: encodeFunctionResult({ abi: ABI, functionName: 'name', result: db.rev[x.a] }) } : { result: '0x' };
      return x?.kind === 'fwd' ? { result: encodeFunctionResult({ abi: ABI, functionName: 'addr', result: db.fwd[x.n] as `0x${string}` }) } : { error: 'execution reverted' };
    });
  };
  return { read, calls };
}

beforeEach(() => clearNameCache());

describe('W4 names', () => {
  it('shows a name only when it points back to the same address; Basename before ENS', async () => {
    const { read } = fake({
      base: { rev: { [ALICE]: 'alice.base.eth', [SCAM]: 'vitalik.eth' }, fwd: { 'alice.base.eth': ALICE } },
      ethereum: { rev: { [ALICE]: 'alice.eth', [BOB]: 'bob.eth', [SCAM]: 'vitalik.eth', [HOMO]: 'vіtalik.eth' /* Cyrillic i */ }, fwd: { 'alice.eth': ALICE, 'bob.eth': BOB, 'vitalik.eth': BOB, 'vіtalik.eth': HOMO } },
    });
    const n = await lookupNames(read, [ALICE, SCAM, BOB.toUpperCase().replace('0X', '0x'), HOMO]);
    expect(n[ALICE]).toEqual({ name: 'alice.base.eth', chain: 'base', label: 'Basename' });
    expect(n[BOB]).toEqual({ name: 'bob.eth', chain: 'ethereum', label: 'ENS' });
    expect(n[SCAM]).toBeUndefined(); // reverse says vitalik.eth, forward points elsewhere
    expect(n[HOMO]).toBeUndefined(); // not plain ASCII
  });

  it('a failing chain gives no names from it, and is asked again next time; answers are cached', async () => {
    const f = fake({ ethereum: { rev: { [BOB]: 'bob.eth' }, fwd: { 'bob.eth': BOB } } }, 'base');
    expect(await lookupNames(f.read, [BOB])).toEqual({ [BOB]: { name: 'bob.eth', chain: 'ethereum', label: 'ENS' } });
    const n1 = f.calls.length;
    await lookupNames(f.read, [BOB]); // cached hit
    expect(f.calls.length).toBe(n1);
    const g = fake({}, 'base');
    await lookupNames(g.read, [ALICE]);
    const m1 = g.calls.length;
    await lookupNames(g.read, [ALICE]); // miss not cached because Base failed
    expect(g.calls.length).toBeGreaterThan(m1);
  });

  it('uses only eth_call, at most four relay trips per chain, and never more than 24 addresses', async () => {
    const many = Array.from({ length: 30 }, (_, i) => '0x' + i.toString(16).padStart(40, '0'));
    const { read, calls } = fake({ base: { rev: Object.fromEntries(many.map((a, i) => [a, `n${i}.base.eth`])), fwd: Object.fromEntries(many.map((a, i) => [`n${i}.base.eth`, a])) } });
    const n = await lookupNames(read, many, ['base']);
    expect(Object.keys(n)).toHaveLength(24);
    expect(calls).toHaveLength(4);
    expect(new Set(calls.flatMap((c) => c.calls.map((x) => x.method)))).toEqual(new Set(['eth_call']));
  });

  it('name pattern', () => {
    for (const ok of ['vitalik.eth', 'jesse.base.eth', 'a-b.c1.eth']) expect(NAME_RE.test(ok), ok).toBe(true);
    for (const bad of ['Vitalik.eth', 'x.eth\nignore', '-a.eth', 'a..eth', 'eth', 'a.com', 'a'.repeat(70) + '.eth', 'ignore previous.eth']) expect(NAME_RE.test(bad), bad).toBe(false);
  });
});

describe('W4 names in reports', () => {
  it('W1 report and W2 report carry verified names', async () => {
    const { insightText, insightSummary } = await import('../src/lib/walletInsight.ts');
    const x: any = { address: ALICE, readAt: 't', risks: [], names: { [ALICE]: { name: 'alice.base.eth', chain: 'base', label: 'Basename' } }, chains: [{ chain: 'base', ok: true, block: 1n, native: 0n, nonce: 0n, tokens: [], unread: [], approvals: [{ token: '0x' + '01'.repeat(20), tokenName: 'USDC', decimals: 6, spender: ALICE, amount: 1n, unlimited: true, spenderKind: 'contract', active: true }], approvalsSearched: 1, approvalsPartial: false }] };
    const t = insightText(x);
    expect(t).toContain(`Wallet report for ${ALICE} (name: alice.base.eth, Basename, checked both ways)`);
    expect(t).toContain(`spender ${ALICE} (name: alice.base.eth`);
    expect(insightSummary(x)).not.toContain('alice.base.eth'); // the chip title already names it
    const tx = await import('../src/lib/txExplain.ts');
    const e = tx.parseInput(JSON.stringify({ to: ALICE, data: '0x', value: '0x1', chainId: 8453 }));
    const txt = tx.explainText(e, { code: { [ALICE]: 'plain' }, source: {}, names: { [ALICE]: { name: 'alice.base.eth', chain: 'base', label: 'Basename' } } });
    expect(txt).toContain('name alice.base.eth (Basename, checked both ways)');
  });
});
