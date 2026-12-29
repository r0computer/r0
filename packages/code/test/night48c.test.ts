// NIGHT-48c: r0 code on a connection that goes silent: the enclave check counts as "not checked" (not as failed), and a
// request that stalls ends with the stall sentence instead of a spinner that never stops.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { runCli } from '../src/cli.ts';
import { r0Client } from '../src/r0client.ts';
import type { ModelClient } from '../src/agent.ts';
import { StalledError } from '../../cli/src/stallFetch.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0code48c-'));

describe('NIGHT-48c r0 code on a silent connection', () => {
  it('a stalled enclave check is "not checked", not "did not pass"', async () => {
    const c = r0Client({ chat: { completions: { create: async () => ({}) } }, models: { list: async () => ({ data: [] }), verify: async () => { throw new StalledError(); } } } as any);
    const v = await c.verify('m');
    expect(v.state).toBe('unreachable');
    const input = new PassThrough(), output = new PassThrough(); let text = '';
    output.on('data', (b) => (text += b));
    const run = runCli({ root: tmp(), client: { async complete() { return { content: 'x' }; } }, input, output, verify: async () => v });
    input.write('/quit\n'); await run;
    expect(text).toContain('Enclave not checked: The connection to r0 sent nothing for 75 seconds, so r0 stopped waiting.');
    expect(text).not.toContain('did not pass');
  });
  it('a request that stalls says so in words and keeps nothing unanswered in the conversation', async () => {
    const m: ModelClient = { async complete() { throw new StalledError(); } };
    const input = new PassThrough(), output = new PassThrough(); let text = '';
    output.on('data', (b) => (text += b));
    const run = runCli({ root: tmp(), client: m, input, output });
    input.write('list the files\n'); await new Promise((ok) => setTimeout(ok, 80));
    expect(text).toContain('Not answered: The connection to r0 sent nothing for 75 seconds, so r0 stopped waiting. Check the internet connection of this computer and try again.');
    expect(text).toContain('Your message is not kept in the conversation');
    input.write('/quit\n'); await run;
  });
});
