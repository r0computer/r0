// NIGHT-3ak: the newest tool output was never shortened. One read_file of a big file (up to 60,000 characters, about
// 19,000 tokens) is more than a 16k-context model reads, so the request was refused, and "/clear" did not help: the
// model read the same file again.
import { describe, it, expect } from 'vitest';
import { charBudget, fitMessages, weigh, type Fit } from '../src/fit.ts';
import type { Msg } from '../src/agent.ts';

const call = (id: string) => ({ id, type: 'function' as const, function: { name: 'read_file', arguments: '{"path":"big.log"}' } });
const convo = (out: string): Msg[] => [{ role: 'system', content: 'sys' }, { role: 'user', content: 'what is in big.log?' }, { role: 'assistant', content: null, tool_calls: [call('a')] }, { role: 'tool', tool_call_id: 'a', content: out }];

describe('NIGHT-3ak: the newest tool output alone is longer than the model reads', () => {
  it('is cut to what fits, keeps its start, and says how to read the rest', () => {
    const lines = Array.from({ length: 3000 }, (_, i) => `line ${i + 1}: ${'x'.repeat(14)}`).join('\n'); // ~66,000 characters
    const ms = convo(lines.slice(0, 60_000));
    const budget = charBudget(16_384, 4096);
    const f: Fit = fitMessages(ms, 1, budget);
    expect(f.fits).toBe(true);
    expect(weigh(JSON.stringify(ms))).toBeLessThanOrEqual(budget);
    const t = ms[3].content as string;
    expect(t.startsWith('line 1: ')).toBe(true);
    expect(t).toMatch(/cut to fit the model's context/);
    expect(t).toMatch(/line range/);
    expect(f.cut).toBe(1);
  });
  it('leaves an output that fits alone', () => {
    const ms = convo('short');
    const f = fitMessages(ms, 1, charBudget(16_384, 4096));
    expect(ms[3].content).toBe('short'); expect(f.cut ?? 0).toBe(0);
  });
});
