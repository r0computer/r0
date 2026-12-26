// NIGHT-3n: command output reaches the model without terminal codes (colours, cursor moves, titles, progress redraws).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { commandEnv, runShell, stripTerminal } from '../src/tools.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3n-'));

describe('NIGHT-3n: no terminal codes in command output', () => {
  it('commands get NO_COLOR and lose the force-colour settings', () => {
    const env = commandEnv({ PATH: '/bin', FORCE_COLOR: '1', CLICOLOR_FORCE: '1', force_color: '3', NO_COLOR: '' });
    expect(env.NO_COLOR).toBe('1');
    for (const k of ['FORCE_COLOR', 'CLICOLOR_FORCE', 'force_color']) expect(env[k]).toBeUndefined();
  });
  it('strips colours, cursor moves, titles, links and progress redraws; plain text is unchanged', () => {
    expect(stripTerminal('\x1b[31m??\x1b[m f\n')).toBe('?? f\n');
    expect(stripTerminal('{ a: \x1b[33m1\x1b[39m, b: \x1b[1;32m\'x\'\x1b[0m }')).toBe("{ a: 1, b: 'x' }");
    expect(stripTerminal('\x1b]0;my title\x07ok\n')).toBe('ok\n');
    expect(stripTerminal('see \x1b]8;;https://example.com\x1b\\the docs\x1b]8;;\x1b\\ now')).toBe('see the docs now');
    expect(stripTerminal('\x1b[2K\x1b[1Gdone\n')).toBe('done\n');
    expect(stripTerminal('10%\r50%\r100%\nnext\n')).toBe('100%\nnext\n');
    expect(stripTerminal('line\r\n'.replace(/\r\n/g, '\n'))).toBe('line\n');
    const plain = 'exit code 0\nplain text, ünïcödé, [brackets] and m\n';
    expect(stripTerminal(plain)).toBe(plain);
  });
  it('a command forcing colours anyway (git with color.ui=always) comes back without codes', async () => {
    let git = true; try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { git = false; }
    if (!git) return;
    const d = tmp();
    execFileSync('git', ['init', '-q'], { cwd: d });
    fs.writeFileSync(path.join(d, 'f.txt'), 'x\n');
    const r = await runShell('git -c color.ui=always status --short', d, 10_000);
    expect(r).toBe('exit code 0\n?? f.txt\n');
  });
  it('a program that colours when FORCE_COLOR is set no longer does', async () => {
    const before = process.env.FORCE_COLOR; process.env.FORCE_COLOR = '1';
    try {
      const r = await runShell(`node -e "console.log(JSON.stringify([process.env.FORCE_COLOR ?? null, process.env.NO_COLOR ?? null]))"`, tmp(), 10_000);
      expect(r).toBe('exit code 0\n[null,"1"]\n');
    } finally { if (before === undefined) delete process.env.FORCE_COLOR; else process.env.FORCE_COLOR = before; }
  });
});
