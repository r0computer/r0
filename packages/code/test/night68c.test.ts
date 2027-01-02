// NIGHT-68c: a reply cut at the output limit with no text and no call (the model thought the whole limit through, seen
// live with Qwen 3.6 on 2027-01-02) was told 'Say "go on" for the rest' although no answer had come.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, type Ask } from '../src/tools.ts';
import { Agent, type ModelClient, type Reply } from '../src/agent.ts';
import { endNote, runCli } from '../src/cli.ts';
import { PassThrough } from 'node:stream';

const yes: Ask = async () => true;
const agent = (replies: Reply[], sent: any[]) => {
  const m: ModelClient = {
    async context() { return { context: 32_768, maxOutput: 4096 }; },
    async complete(p) { sent.push(JSON.parse(JSON.stringify(p.messages))); return replies.shift() ?? { content: 'done' }; },
  };
  return new Agent(new Workspace(fs.mkdtempSync(path.join(os.tmpdir(), 'r068c-')), yes), m, 'small');
};

describe('NIGHT-68c', () => {
  it('a first reply that only thought says so, keeps nothing, and the next question goes alone', async () => {
    const sent: any[] = []; const ag = agent([{ content: null, cut: true }, { content: 'an answer' }], sent);
    const notes: string[] = []; const texts: string[] = [];
    await ag.turn('what is in the config?', (e) => { if (e.type === 'note') notes.push(e.text); if (e.type === 'text') texts.push(e.text); });
    expect(notes).toEqual(['The model used its whole output limit (4096 tokens) thinking and wrote no answer. Nothing was changed; a narrower question may help.']);
    expect(notes.join()).not.toMatch(/go on/);
    expect(texts).toEqual([]);
    expect(ag.lastEnd).toBe('dropped');
    expect(endNote('dropped', false)).toMatch(/Type it again/);
    await ag.turn('what is in the config, in one line?', () => {});
    const users = sent[1].filter((x: any) => x.role === 'user').map((x: any) => x.content);
    expect(users).toEqual(['what is in the config, in one line?']);
    expect(sent[1].some((x: any) => x.role === 'assistant' && !x.content && !x.tool_calls)).toBe(false);
  });

  it('after steps that were done, it says so and keeps the steps for "go on"', async () => {
    const sent: any[] = [];
    const call = { id: 'c1', type: 'function' as const, function: { name: 'list_files', arguments: '{"path":"."}' } };
    const ag = agent([{ content: null, tool_calls: [call] }, { content: '  ', cut: true }], sent);
    const notes: string[] = [];
    await ag.turn('look around', (e) => { if (e.type === 'note') notes.push(e.text); });
    expect(notes).toEqual(['The model used its whole output limit (4096 tokens) thinking and wrote no answer.']);
    expect(ag.lastEnd).toBe('partial');
  });

  it('an answer with text that stopped at the limit still says "go on"', async () => {
    const ag = agent([{ content: 'Part one', cut: true }], []);
    const notes: string[] = [];
    await ag.turn('explain', (e) => { if (e.type === 'note') notes.push(e.text); });
    expect(notes[0]).toMatch(/Say "go on" for the rest\./);
  });

  it('credits used up after a step: the end line does not offer "go on" (the note says how to get credits)', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r068c-'));
    fs.writeFileSync(path.join(d, 'today.py'), 'print(1)\n');
    const call = { id: 'c1', type: 'function' as const, function: { name: 'read_file', arguments: '{"path":"today.py"}' } };
    let n = 0;
    const m: ModelClient = { async complete() { n++; if (n === 1) return { content: null, tool_calls: [call], credits: 1 }; throw Object.assign(new Error('this needs 1 credit and 0 are left for this r0 server; nothing was sent and nothing is bought without a wallet'), { status: 402 }); } };
    const input = new PassThrough(), output = new PassThrough(); let text = '';
    output.on('data', (b) => (text += b));
    const run = runCli({ root: d, client: m, input, output, credits: { kind: 'saved', perDay: 20, left: () => undefined } });
    await new Promise((ok) => setTimeout(ok, 20));
    input.write('what does today.py print?\n');
    await new Promise((ok) => setTimeout(ok, 150));
    input.write('/quit\n');
    await run;
    expect(text).toContain('The credits in your credits file are used up. Nothing was sent.');
    expect(text).toContain('The steps above were done.');
    expect(text).not.toContain('Say "go on"');
    expect(endNote('partial', false)).toContain('Say "go on"');
    expect(endNote('partial', true, true)).toBe('The steps above were done (/undo puts back the last file change).');
  });
});
