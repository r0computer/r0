// NIGHT-3h: a long r0 code session is fitted to the model instead of failing on every later message.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { Workspace, type Ask } from '../src/tools.ts';
import { Agent, type ModelClient, type Msg, type Reply } from '../src/agent.ts';
import { runCli } from '../src/cli.ts';
import { charBudget, fitMessages, MAX_BODY_CHARS, contextErrorText } from '../src/fit.ts';

const yes: Ask = async () => true;
const call = (name: string, args: unknown, id = 'c' + Math.random()) => ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });
const big = (n: number, ch = 'x') => ch.repeat(n);
/** Every tool message answers a tool call of the assistant message before it (providers refuse anything else). */
function paired(ms: Msg[]): boolean {
  const open = new Set<string>();
  for (const m of ms) {
    if (m.role === 'assistant') { open.clear(); for (const c of m.tool_calls ?? []) open.add(c.id); }
    else if (m.role === 'tool') { if (!open.has(m.tool_call_id)) return false; }
    else open.clear();
  }
  return true;
}
function exchange(n: number, out: number): Msg[] {
  const id = 'x' + n;
  return [{ role: 'user', content: 'task ' + n }, { role: 'assistant', content: null, tool_calls: [call('read_file', { path: 'f' }, id)] }, { role: 'tool', tool_call_id: id, content: big(out) }, { role: 'assistant', content: 'done ' + n }];
}

describe('NIGHT-3h fitMessages', () => {
  it('shortens older tool outputs first, oldest first, and keeps the newest whole', () => {
    const ms: Msg[] = [{ role: 'system', content: 'sys' }, ...exchange(1, 20_000), ...exchange(2, 20_000), ...exchange(3, 20_000)];
    const f = fitMessages(ms, 9, 45_000);
    expect(f.fits).toBe(true); expect(f.dropped).toBe(0);
    expect(f.shortened).toBe(1);
    expect(String(ms[3].content)).toMatch(/^\[Output left out to fit the model's context\. It began: x+…\] Run the tool again if you need it\.$/);
    expect(ms[11].content).toHaveLength(20_000);
    expect(paired(ms)).toBe(true);
  });
  it('then leaves out the oldest whole exchanges, never the current task', () => {
    const ms: Msg[] = [{ role: 'system', content: 'sys' }, ...exchange(1, 2_000), ...exchange(2, 2_000), { role: 'user', content: big(9_000, 'q') }];
    const f = fitMessages(ms, 9, 9_000);
    expect(f.dropped).toBe(2); expect(f.removed).toBe(8);
    expect(ms.map((m) => m.role)).toEqual(['system', 'user']);
    expect(ms[1].content).toHaveLength(9_000); // the current task stays whole even if it does not fit
    expect(f.fits).toBe(false);
  });
  it('budget: context minus the answer and a margin, never above the gateway body limit', () => {
    expect(charBudget(32_768, 4096)).toBe(Math.floor((32_768 - 4096) * 0.9 * 3.2));
    expect(charBudget(1_000_000, 4096)).toBe(MAX_BODY_CHARS);
    expect(charBudget(undefined, 4096)).toBe(MAX_BODY_CHARS);
  });
});

describe('NIGHT-3h a long session', () => {
  it('every request fits the model, the user is told once per task, and tool calls stay paired', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0fit-'));
    for (const n of ['a', 'b', 'c', 'd', 'e', 'f']) fs.writeFileSync(path.join(d, n + '.log'), (n + ' line\n').repeat(9_000)); // ~63 KB each
    const seen: number[] = []; const sent: Msg[][] = [];
    const replies: Reply[] = [];
    for (const n of ['a', 'b', 'c', 'd', 'e', 'f']) replies.push({ content: null, tool_calls: [call('read_file', { path: n + '.log' })] }, { content: 'read ' + n });
    const m: ModelClient = {
      async context() { return { context: 32_768, maxOutput: 4096 }; },
      async complete(p) { seen.push(JSON.stringify(p.messages).length + JSON.stringify(p.tools).length); sent.push(JSON.parse(JSON.stringify(p.messages))); return replies.shift() ?? { content: 'done' }; },
    };
    const ag = new Agent(new Workspace(d, yes), m, 'Qwen/Qwen3.6-35B-A3B-FP8');
    const notes: string[] = [];
    for (const n of ['a', 'b', 'c', 'd', 'e', 'f']) await ag.turn('read ' + n + '.log', (e) => { if (e.type === 'note') notes.push(e.text); });
    const budget = charBudget(32_768, 4096);
    for (const s of seen) expect(s).toBeLessThanOrEqual(budget);
    for (const s of sent) expect(paired(s)).toBe(true);
    expect(notes.length).toBeGreaterThanOrEqual(1);
    expect(notes.length).toBeLessThanOrEqual(6);
    expect(notes[0]).toMatch(/^The conversation is getting longer than Qwen\/Qwen3\.6-35B-A3B-FP8 can read at once: .*\. \/clear starts a new conversation \(files are kept\)\.$/);
    expect(sent.at(-1)!.at(-2)).toMatchObject({ role: 'assistant' });
    expect(sent.at(-1)!.some((x) => x.role === 'user' && x.content === 'read f.log')).toBe(true);
  });
  it("the provider's 'too long' answer becomes a plain sentence, and the next message is fitted and works", async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0fit-'));
    let n = 0;
    const m: ModelClient = {
      async context() { return { context: 32_768, maxOutput: 4096 }; },
      async complete() { n++; if (n === 1) throw Object.assign(new Error("This model's maximum context length is 32768 tokens. However, your messages resulted in 40211 tokens."), { status: 400 }); return { content: 'fine' }; },
    };
    const input = new PassThrough(), output = new PassThrough(); let text = '';
    output.on('data', (b) => (text += b));
    const run = runCli({ root: d, client: m, input, output, model: 'Qwen/Qwen3.6-35B-A3B-FP8' } as any);
    await new Promise((ok) => setTimeout(ok, 30));
    input.write('first\n'); await new Promise((ok) => setTimeout(ok, 100));
    input.write('second\n'); await new Promise((ok) => setTimeout(ok, 100));
    input.write('/quit\n'); await run;
    expect(text).toContain(contextErrorText('Qwen/Qwen3.6-35B-A3B-FP8').slice(0, 40));
    expect(text).toContain('/clear to start a new one (your files are kept), or /model to pick a model with a larger context');
    expect(text).not.toMatch(/maximum context length is 32768/);
    expect(text).toContain('fine');
  });
});
