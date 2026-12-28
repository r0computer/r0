// NIGHT-3aj: r0 code fitted the conversation by counting characters (3.2 a token, one byte each). Chinese, Japanese and
// Korean text is about one token a character and three bytes in UTF-8, Cyrillic or Greek about two, so a project with
// such comments or docs outgrew the model (or r0's body limit) while r0 code thought it fitted, and the provider
// refused the request.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, type Ask } from '../src/tools.ts';
import { Agent, type ModelClient, type Msg, type Reply } from '../src/agent.ts';
import { charBudget, fitMessages, weigh, CHARS_PER_TOKEN, MAX_BODY_CHARS } from '../src/fit.ts';

const yes: Ask = async () => true;
const call = (name: string, args: unknown, id: string) => ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });
const cjk = (n: number) => '这是一个测试文件的说明'.repeat(Math.ceil(n / 11)).slice(0, n);
const ex = (n: number, content: string): Msg[] => [{ role: 'user', content: 'task ' + n }, { role: 'assistant', content: null, tool_calls: [call('read_file', { path: 'f' }, 'x' + n)] }, { role: 'tool', tool_call_id: 'x' + n, content }, { role: 'assistant', content: 'done ' + n }];

describe('NIGHT-3aj: text that is not English', () => {
  it('weighs CJK at least a token a character and at least its UTF-8 bytes, Cyrillic at least its bytes', () => {
    expect(weigh('abc')).toBe(3);
    expect(weigh(cjk(1000))).toBeGreaterThanOrEqual(1000 * CHARS_PER_TOKEN);
    expect(weigh(cjk(1000))).toBeGreaterThanOrEqual(Buffer.byteLength(cjk(1000)));
    const ru = 'Привет мир, это проверка. '.repeat(40);
    expect(weigh(ru)).toBeGreaterThanOrEqual(Buffer.byteLength(ru));
    expect(weigh('😀')).toBeGreaterThanOrEqual(4);
  });

  it('a 16k-context model and two files of Chinese notes: the older output is shortened before sending', () => {
    // 6,000 CJK characters each: about 6,000 tokens each; counted as characters it was 2 x 1,900 "tokens"
    const ms: Msg[] = [{ role: 'system', content: 'sys' }, ...ex(1, cjk(6000)), ...ex(2, cjk(6000)), { role: 'user', content: 'now' }];
    const f = fitMessages(ms, ms.length - 1, charBudget(16_384, 4096));
    expect(f.shortened + f.dropped).toBeGreaterThan(0);
    expect(weigh(JSON.stringify(ms))).toBeLessThanOrEqual(charBudget(16_384, 4096));
  });

  it("r0's body limit counts bytes: 300,000 CJK characters (900 KB) are cut down for a 1M-context model", () => {
    const ms: Msg[] = [{ role: 'system', content: 'sys' }, ...ex(1, cjk(150_000)), ...ex(2, cjk(150_000)), { role: 'user', content: 'now' }];
    fitMessages(ms, ms.length - 1, charBudget(1_048_576, 4096));
    expect(Buffer.byteLength(JSON.stringify(ms))).toBeLessThanOrEqual(MAX_BODY_CHARS);
  });

  it('the agent sends no more than the model reads, with Chinese files', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0aj-'));
    for (const n of ['a', 'b', 'c']) fs.writeFileSync(path.join(d, n + '.md'), cjk(5000));
    const replies: Reply[] = [];
    for (const n of ['a', 'b', 'c']) replies.push({ content: null, tool_calls: [call('read_file', { path: n + '.md' }, 'r' + n)] }, { content: 'read ' + n });
    const seen: number[] = [];
    const m: ModelClient = {
      async context() { return { context: 16_384, maxOutput: 4096 }; },
      async complete(p) { seen.push(weigh(JSON.stringify(p.messages)) + weigh(JSON.stringify(p.tools))); return replies.shift() ?? { content: 'done' }; },
    };
    const ag = new Agent(new Workspace(d, yes), m, 'small');
    for (const n of ['a', 'b', 'c']) await ag.turn('read ' + n + '.md', () => {});
    for (const s of seen) expect(s).toBeLessThanOrEqual(charBudget(16_384, 4096));
  });
});
