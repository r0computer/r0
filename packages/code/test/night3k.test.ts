// NIGHT-3k: list_files and search leave out what git ignores (build output, coverage, logs, caches), as `git grep` would;
// read_file still reads such a file by name; outside a git project only the fixed folders are skipped, as before.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Workspace, type Ask } from '../src/tools.ts';

const yes: Ask = async () => true;
function project(git: boolean) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3k-'));
  const w = (f: string, t: string) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); };
  w('src/app.ts', 'export const needle = 1;\n');
  w('coverage/lcov.info', 'needle in coverage\n');
  w('logs/today.log', 'needle in a log\n');
  w('src/gen.ts', 'needle generated\n');
  w('.gitignore', 'coverage/\n*.log\nsrc/gen.ts\n');
  if (git) execFileSync('git', ['init', '-q'], { cwd: d });
  return d;
}
describe('NIGHT-3k git-ignored files', () => {
  it('search: only tracked or untracked-but-not-ignored files, with a note', () => {
    const ws = new Workspace(project(true), yes, { autoApprove: true });
    const r = ws.search('needle', '.');
    expect(r).toContain('src/app.ts:1:');
    expect(r).not.toMatch(/coverage|today\.log|gen\.ts/);
    expect(r).toMatch(/ignored by git not searched/);
  });
  it('list: ignored entries left out, said once; an ignored folder listed by name still shows', () => {
    const d = project(true);
    const ws = new Workspace(d, yes, { autoApprove: true });
    const l = ws.list('.', 3);
    expect(l).toContain('src/app.ts');
    expect(l).not.toMatch(/coverage\/|today\.log|gen\.ts/);
    expect(l).toMatch(/ignored by git left out; read_file still reads them by name/);
    expect(ws.list('coverage', 1)).toContain('coverage/lcov.info');
  });
  it('read_file still reads an ignored file by name', async () => {
    const ws = new Workspace(project(true), yes, { autoApprove: true });
    expect(await ws.read('logs/today.log')).toContain('needle in a log');
  });
  it('a subfolder of a git project as the project folder', () => {
    const d = project(true);
    const ws = new Workspace(path.join(d, 'src'), yes, { autoApprove: true });
    const r = ws.search('needle', '.');
    expect(r).toContain('app.ts:1:'); expect(r).not.toContain('gen.ts');
  });
  it('not a git project: as before (fixed folders only, no note)', () => {
    const ws = new Workspace(project(false), yes, { autoApprove: true });
    const r = ws.search('needle', '.');
    expect(r).toMatch(/coverage\/lcov\.info/);
    expect(r).not.toMatch(/ignored by git/);
  });
});
