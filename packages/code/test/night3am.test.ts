// NIGHT-3am: the fit shortened tool outputs and left out old exchanges, but never the model's own tool calls. A
// write_file carries the whole file in its arguments, so a task that writes a few big files outgrew the model (the
// current task is never left out) and every further request in it was refused.
import { describe, it, expect } from 'vitest';
import { charBudget, fitMessages, weigh } from '../src/fit.ts';
import type { Msg } from '../src/agent.ts';

const write = (id: string, path: string, content: string) => ({ id, type: 'function' as const, function: { name: 'write_file', arguments: JSON.stringify({ path, content }) } });
function task(): Msg[] {
  const ms: Msg[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'write the three modules' }];
  for (const n of ['a', 'b', 'c']) ms.push({ role: 'assistant', content: null, tool_calls: [write(n, `src/${n}.ts`, `// ${n}\n` + 'export const x = 1;\n'.repeat(1200))] }, { role: 'tool', tool_call_id: n, content: `Wrote src/${n}.ts` });
  return ms;
}

describe('NIGHT-3am: big tool-call arguments of older steps', () => {
  it('are shortened (oldest first, the newest kept), stay valid JSON with the path, and the request fits', () => {
    const ms = task(), budget = charBudget(16_384, 4096);
    expect(weigh(JSON.stringify(ms))).toBeGreaterThan(budget);
    const f = fitMessages(ms, 1, budget);
    expect(f.fits).toBe(true);
    const args = ms.filter((m) => m.role === 'assistant').map((m: any) => JSON.parse(m.tool_calls[0].function.arguments));
    expect(args.map((a) => a.path)).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    expect(args[0].content).toMatch(/^\[Left out to fit the model's context/);
    expect(args[2].content.startsWith('// c\n')).toBe(true); // the newest call stays whole
  });
});
