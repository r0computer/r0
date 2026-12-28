// NIGHT-3an: a tool call cut off at the model's output limit (a big write_file) was told only "send the JSON again",
// so the model sent the same call and was cut off at the same place, step after step. An answer cut at the limit
// ended as if whole.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, type Ask } from '../src/tools.ts';
import { Agent, endsEarly, type ModelClient, type Reply } from '../src/agent.ts';
import { r0Client } from '../src/r0client.ts';

const yes: Ask = async () => true;
const big = '{"path":"src/big.ts","content":"export const a = 1;\\n' + 'x'.repeat(5000);
const call = (name: string, args: string, id = 'c1') => ({ id, type: 'function' as const, function: { name, arguments: args } });

describe('NIGHT-3an', () => {
  it('a cut-off call is named as cut off, writes nothing, and leaves no broken JSON in the history', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0an-'));
    const replies: Reply[] = [{ content: null, tool_calls: [call('write_file', big)], cut: true }, { content: 'ok, in parts' }];
    const sent: any[] = [];
    const m: ModelClient = {
      async context() { return { context: 32_768, maxOutput: 4096 }; },
      async complete(p) { sent.push(JSON.parse(JSON.stringify(p.messages))); return replies.shift() ?? { content: 'done' }; },
    };
    const ag = new Agent(new Workspace(d, yes), m, 'small');
    const results: string[] = [];
    await ag.turn('write a big file', (e) => { if (e.type === 'tool') results.push(e.result); });
    expect(results[0]).toBe("Error: this write_file call was cut off at the model's output limit (4096 tokens), so its arguments are incomplete. Nothing was run or written. Do not send the same call again: it would be cut off at the same place. Write a big file in parts: write_file with a first part well under the limit, then add the rest with edit_file, one part per call.");
    expect(fs.existsSync(path.join(d, 'src/big.ts'))).toBe(false);
    const hist = sent[1].find((x: any) => x.role === 'assistant' && x.tool_calls);
    expect(hist.tool_calls[0].function.arguments).toBe('{}');
    for (const msg of sent[1]) for (const c of msg.tool_calls ?? []) expect(() => JSON.parse(c.function.arguments)).not.toThrow();
  });

  it('without finish_reason, JSON that stops early is taken as cut off; JSON written wrong is not', async () => {
    const ag = new Agent(new Workspace(fs.mkdtempSync(path.join(os.tmpdir(), 'r0an-')), yes), { async complete() { return { content: 'x' }; } }, 'm');
    expect(await ag.runTool('write_file', big)).toMatch(/^Error: this write_file call was cut off at the model's output limit, so/);
    expect(await ag.runTool('run_command', '{"command":"npm test"')).toMatch(/cut off.*Send a shorter call\.$/);
    expect(await ag.runTool('read_file', "{path: 'a'}")).toBe('Error: the arguments were not valid JSON. Send them again as JSON.');
    expect(endsEarly('{"a":1', 'Expected \',\' or \'}\' after property value in JSON at position 6')).toBe(true);
    expect(endsEarly('{"a":1 x}', 'Expected \',\' or \'}\' after property value in JSON at position 7')).toBe(false);
  });

  it('an answer cut at the limit says so; r0Client reports finish_reason length', async () => {
    const notes: string[] = [];
    const ag = new Agent(new Workspace(fs.mkdtempSync(path.join(os.tmpdir(), 'r0an-')), yes), { async context() { return { maxOutput: 4096 }; }, async complete() { return { content: 'The first half', cut: true }; } }, 'm');
    await ag.turn('explain', (e) => { if (e.type === 'note') notes.push(e.text); });
    expect(notes).toEqual(['The answer stopped at the model\'s output limit (4096 tokens). Say "go on" for the rest.']);
    const c = r0Client({ chat: { completions: { create: async () => ({ choices: [{ message: { content: 'hi' }, finish_reason: 'length' }] }) } }, models: { list: async () => ({ data: [] }) } } as any);
    expect((await c.complete({ model: 'm', messages: [], tools: [] })).cut).toBe(true);
    const c2 = r0Client({ chat: { completions: { create: async () => ({ choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }] }) } }, models: { list: async () => ({ data: [] }) } } as any);
    expect((await c2.complete({ model: 'm', messages: [], tools: [] })).cut).toBeUndefined();
  });
});
