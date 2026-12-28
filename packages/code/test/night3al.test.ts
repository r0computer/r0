// NIGHT-3al: r0 code cuts long text by length (tool output at 60,000 characters, stubs at 300, a fitted output at
// a line end or not). A cut inside an emoji or another character outside the basic plane left half of it (a lone
// surrogate). JSON carries it as "\ud83d"; Python, which model servers run on, cannot encode it ("surrogates not
// allowed"), and as it stays in the conversation, every later request carried it too.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, type Ask } from '../src/tools.ts';
import { Agent, type ModelClient, type Reply } from '../src/agent.ts';
import { wellFormed, stubOf } from '../src/fit.ts';

const yes: Ask = async () => true;
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('NIGHT-3al: no half characters go to the model', () => {
  it('wellFormed replaces a lone half and keeps whole pairs', () => {
    expect(wellFormed('a😀b')).toBe('a😀b');
    expect(wellFormed('a😀b'.slice(0, 2))).toBe('a\uFFFD');
    expect(wellFormed('a😀b'.slice(2))).toBe('\uFFFDb');
    expect(LONE.test(stubOf('x'.repeat(299) + '😀'.repeat(5)))).toBe(false);
  });
  it('a command output cut at 60,000 characters inside an emoji reaches the model whole', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0al-'));
    fs.writeFileSync(path.join(d, 'big.txt'), 'x'.repeat(59_999) + '😀'.repeat(10) + '\n');
    const replies: Reply[] = [{ content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'read_file', arguments: '{"path":"big.txt"}' } }] }, { content: 'ok' }];
    const sent: string[] = [];
    const m: ModelClient = { async complete(p) { sent.push(JSON.stringify(p.messages)); return replies.shift() ?? { content: 'done' }; } };
    const ag = new Agent(new Workspace(d, yes), m, 'model');
    await ag.turn('read big.txt', () => {});
    expect(sent.length).toBe(2);
    for (const s of sent) expect(s).not.toMatch(/\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f])/i);
  });
});
