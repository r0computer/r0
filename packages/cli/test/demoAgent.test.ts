import { describe, it, expect } from 'vitest';
import { runDemoAgent, enclaveSentence, DEMO_QUESTIONS, type StepEvent } from '../src/demoAgent.ts';

const ADDR = '0x1234567890abcdef1234567890abcdef12345678', TX = '0x' + 'cd'.repeat(32), HASH = '0x' + 'ab'.repeat(32);
function fake(o: { balance?: bigint | undefined; verify?: any; answer?: string; receipt?: boolean; buy?: boolean; capped?: boolean; throwOnAsk?: string } = {}) {
  const events: StepEvent[] = [], bought: { credits: number; tx?: string }[] = [], asked: any[] = [];
  let live = 0;
  const r0: any = {
    models: { verify: async () => o.verify ?? { state: 'verified', summary: 'Intel TDX and NVIDIA H200 verified', checks: [{ status: 'pass' }, { status: 'pass' }] } },
    chat: { completions: { create: async (p: any) => {
      asked.push(p);
      if (o.buy !== false) bought.push({ credits: 100, tx: TX });
      if (o.throwOnAsk) throw new Error(o.throwOnAsk);
      return { choices: [{ message: { content: o.answer ?? 'It keeps data in use sealed.' } }], r0: { receipt: o.receipt === false ? undefined : { receiptHash: HASH } } };
    } } },
  };
  const run = (question = 0) => runDemoAgent({ r0, address: ADDR, balance: async () => ('balance' in o ? o.balance : 4_900_000n), emit: (e) => events.push(e), bought, question,
    takeLive: () => { if (o.capped) throw new Error('cap'); live++; } });
  return { run, events, asked, live: () => live };
}
const final = (ev: StepEvent[]) => { const m = new Map<string, StepEvent>(); for (const e of ev) m.set(e.step, e); return m; };

describe('example agent (X7)', () => {
  it('reads its wallet, checks the enclave, pays, asks one fixed question and shows the receipt', async () => {
    const f = fake();
    expect(await f.run(1)).toBe(true);
    const s = final(f.events);
    expect([...s.values()].every((e) => e.state === 'ok')).toBe(true);
    expect(s.get('wallet')!.text).toContain('4.90 test USDC');
    expect(s.get('wallet')!.links![0].href).toBe(`https://sepolia.basescan.org/address/${ADDR}`);
    expect(s.get('pay')!.links![0].href).toBe(`https://sepolia.basescan.org/tx/${TX}`);
    expect(s.get('answer')).toMatchObject({ answer: 'It keeps data in use sealed.', receiptHash: HASH });
    expect(f.asked[0].messages).toEqual([{ role: 'user', content: DEMO_QUESTIONS[1] }]);
    expect(f.live()).toBe(1);
  });
  it('stops before paying or asking when the wallet is empty, unreadable, the enclave fails, or the day is used up', async () => {
    for (const o of [{ balance: 50_000n }, { balance: undefined }, { verify: { state: 'failed', summary: 'x', checks: [{ status: 'fail', label: 'TDX quote' }] } }, { capped: true }]) {
      const f = fake(o);
      expect(await f.run()).toBe(false);
      expect(f.asked).toHaveLength(0);
      expect(f.events.at(-1)!.state).toBe('fail');
    }
    expect(fake({ balance: 50_000n }).run).toBeDefined();
    const f = fake({ balance: 50_000n }); await f.run();
    expect(f.events.at(-1)!.text).toMatch(/0\.05 test USDC, less than one credit pack/);
  });
  it('an answer without a receipt is not a success, and errors carry no long hex', async () => {
    const f = fake({ receipt: false }); expect(await f.run()).toBe(false);
    const g = fake({ buy: false, throwOnAsk: 'payment failed: key 0x' + 'ee'.repeat(32) });
    expect(await g.run()).toBe(false);
    const s = final(g.events);
    expect(s.get('pay')!.state).toBe('fail');
    expect(s.get('ask')!.text).not.toContain('ee'.repeat(32));
  });
  it('questions come from the fixed list only', async () => {
    const f = fake(); await f.run(-1); await f.run(7);
    expect(f.asked.map((a) => a.messages[0].content)).toEqual([DEMO_QUESTIONS[4], DEMO_QUESTIONS[2]]);
  });
  it('says in plain words that the checks that did not pass are notes, not failures (X7-runs)', () => {
    const checks = [...Array.from({ length: 12 }, (_, i) => ({ id: 'p' + i, status: 'pass' })),
      { id: 'engine-advisory', status: 'warn' }, { id: 'containers', status: 'skip' }, { id: 'operator', status: 'skip' }];
    const t = enclaveSentence(checks, 'Verified: running in a sealed enclave.');
    expect(t).toMatch(/^12 of 15 checks passed on this computer and none failed: Verified: running in a sealed enclave\. The other 3 are notes, not failures: /);
    expect(t).toContain('cannot be checked against known flaws');
    expect(t).toContain('the provider can update helper software after boot');
    expect(t).toContain('physical attacks on the server are not covered');
    expect(enclaveSentence([{ id: 'a', status: 'pass' }], 'Verified.')).toBe('1 of 1 checks passed on this computer and none failed: Verified.');
    expect(enclaveSentence([{ id: 'a', status: 'pass' }, { id: 'operator', status: 'skip' }], 'Verified')).toMatch(/The other one is a note, not a failure: the data centre/);
  });
});
