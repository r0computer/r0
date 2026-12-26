// NIGHT-3l: a command that would open an editor (git commit without -m, with EDITOR=vi) stops at once with git's own
// "use -m" message instead of hanging until the time limit; git never waits for a password at a terminal.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runShell, commandEnv } from '../src/tools.ts';

describe('NIGHT-3l commands that want an editor or a password', () => {
  it("the user's editor settings are replaced for commands only, whatever their letter case", () => {
    const env = commandEnv({ EDITOR: 'vi', VISUAL: 'code -w', GIT_EDITOR: 'nano', git_editor: 'x', PATH: '/bin' });
    expect(env.EDITOR).toBe('false'); expect(env.VISUAL).toBe('false'); expect(env.GIT_EDITOR).toBe('false');
    expect(env.GIT_TERMINAL_PROMPT).toBe('0'); expect('git_editor' in env).toBe(false); expect(env.PATH).toBe('/bin');
  });
  it("git commit without -m and EDITOR=vi: back in seconds with git's message, not at the time limit", async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3l-'));
    const git = (...a: string[]) => execFileSync('git', a, { cwd: d });
    git('init', '-q'); git('config', 'user.email', 'a@example.com'); git('config', 'user.name', 't');
    fs.writeFileSync(path.join(d, 'f'), 'x\n'); git('add', 'f');
    const keep = { EDITOR: process.env.EDITOR, GIT_EDITOR: process.env.GIT_EDITOR };
    process.env.EDITOR = 'vi'; delete process.env.GIT_EDITOR;
    try {
      const t = Date.now();
      const r = await runShell('git commit', d, 20_000);
      expect(Date.now() - t).toBeLessThan(5000);
      expect(r).toMatch(/^exit code 1\n/);
      expect(r).toMatch(/-m or -F|problem with the editor|cannot run/i);
      expect(r).not.toMatch(/stopped after/);
    } finally { for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  });
});
