// NIGHT-4e: the opencode.json that `r0 endpoint` prints is the one docs.r0.computer/opencode shows.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openCodeConfig } from '../src/r0.ts';

const PAGE = path.join(os.homedir(), 'work/site/docs-src/pages/17-opencode.md');

describe('NIGHT-4e: r0 endpoint prints the documented OpenCode config', () => {
  it('turns sharing off and tools on for every model it names', () => {
    const c: any = openCodeConfig(8791);
    expect(c.share).toBe('disabled');
    expect(c.provider.r0.options.baseURL).toBe('http://127.0.0.1:8791/v1');
    for (const m of Object.values<any>(c.provider.r0.models)) expect(m.tool_call).toBe(true);
    expect(c.model.slice(3) in c.provider.r0.models).toBe(true);
  });

  it.skipIf(!fs.existsSync(PAGE))('equals the block on the OpenCode docs page', () => {
    const block = /```json\n(\{\n\s+"\$schema": "https:\/\/opencode\.ai[\s\S]*?)^```$/m.exec(fs.readFileSync(PAGE, 'utf8'));
    expect(block).not.toBeNull();
    expect(JSON.parse(block![1])).toEqual(openCodeConfig());
  });
});
