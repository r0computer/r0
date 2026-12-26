// NIGHT-3aa: a command that only changes folder is not run (it would change nothing for the next command), and says why.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, onlyCd, TOOLS } from '../src/tools.ts';

describe('NIGHT-3aa', () => {
  it('knows a command that only changes folder', () => {
    for (const [c, d] of [['cd frontend', 'frontend'], ['  cd ./web/app ; ', './web/app'], ['cd', ''], ['pushd src', 'src'], ['Set-Location -Path api', 'api'], ['cd "my app"', '"my app"'], ['CD src', 'src']] as const) expect(onlyCd(c), c).toBe(d);
    for (const c of ['cd src && npm test', 'cd src; ls', 'cdk deploy', 'cd src | cat', 'npm test', 'cd a b']) expect(onlyCd(c), c).toBeUndefined();
  });
  it('is answered without asking and without running', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0c-3aa-'));
    const asked: string[] = [];
    const w = new Workspace(d, async (q) => { asked.push(q.title); return true; });
    const r = await w.call('run_command', { command: 'cd frontend' });
    expect(r).toBe('Not run, and the user was not asked: every command starts in the project folder, so "cd frontend" on its own changes nothing for the next command. Put it in the same command, for example: cd frontend && npm test');
    expect(asked).toEqual([]);
    expect(String(await w.call('run_command', { command: 'cd . && echo here' }))).toMatch(/here/);
    expect(asked).toEqual(['Run this command?']);
  });
  it('the tool description says so', () => {
    expect(TOOLS.find((t) => t.name === 'run_command')!.description).toMatch(/Every command starts in the project folder: to work in a subfolder, use cd FOLDER && COMMAND in one command\./);
  });
});
