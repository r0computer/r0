// NIGHT-3m: r0 code replaces a file in one step (temporary file + rename), so a full disk or a stop half way never
// leaves the user's file empty or cut short.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, replaceFile } from '../src/tools.ts';

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3m-'));
const yes = async () => true;
const enospc = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });

describe('NIGHT-3m: files are replaced in one step', () => {
  it('a full disk half way through leaves the file as it was and no temporary file', () => {
    const d = dir(), f = path.join(d, 'a.txt');
    fs.writeFileSync(f, 'the user\'s work\n'.repeat(1000));
    let writes = 0;
    const io = { ...fs, writeSync: (fd: number, b: any, off?: any, len?: any) => { if (++writes > 1) throw enospc(); return fs.writeSync(fd, b, off, Math.min(len, 100)); } } as any;
    expect(() => replaceFile(f, 'new text\n'.repeat(1000), io)).toThrow(/ENOSPC/);
    expect(fs.readFileSync(f, 'utf8')).toBe('the user\'s work\n'.repeat(1000));
    expect(fs.readdirSync(d)).toEqual(['a.txt']);
  });

  it('the old way (writeFileSync in place) would have lost it: the check above is a real one', () => {
    const d = dir(), f = path.join(d, 'a.txt');
    fs.writeFileSync(f, 'the user\'s work\n');
    const fd = fs.openSync(f, 'w'); fs.closeSync(fd); // what writeFileSync does first: the file is empty from here on
    expect(fs.readFileSync(f, 'utf8')).toBe('');
  });

  it('keeps permissions (an executable script stays executable), links and other files', async () => {
    const d = dir(), f = path.join(d, 'run.sh');
    fs.writeFileSync(f, '#!/bin/sh\necho one\n'); fs.chmodSync(f, 0o751);
    fs.symlinkSync('run.sh', path.join(d, 'link.sh'));
    const ws = new Workspace(d, yes, { autoApprove: true });
    expect(await ws.edit('link.sh', 'echo one', 'echo two')).toBe('Done: edit run.sh.');
    expect(fs.readFileSync(f, 'utf8')).toBe('#!/bin/sh\necho two\n');
    if (process.platform !== 'win32') expect(fs.statSync(f).mode & 0o777).toBe(0o751);
    expect(fs.lstatSync(path.join(d, 'link.sh')).isSymbolicLink()).toBe(true);
    expect(ws.undo()).toBe('Undone: Edit run.sh.');
    expect(fs.readFileSync(f, 'utf8')).toBe('#!/bin/sh\necho one\n');
    if (process.platform !== 'win32') expect(fs.statSync(f).mode & 0o777).toBe(0o751);
    expect(fs.readdirSync(d).sort()).toEqual(['link.sh', 'run.sh']);
  });

  it('a writable file in a folder where no new file can be made is still written (in place, as before)', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const d = dir(), sub = path.join(d, 'ro'), f = path.join(sub, 'a.txt');
    fs.mkdirSync(sub); fs.writeFileSync(f, 'one\n'); fs.chmodSync(sub, 0o555);
    try {
      expect(await new Workspace(d, yes, { autoApprove: true }).write('ro/a.txt', 'two\n')).toBe('Done: replace ro/a.txt.');
      expect(fs.readFileSync(f, 'utf8')).toBe('two\n');
    } finally { fs.chmodSync(sub, 0o755); }
  });

  it('a failed rename removes the temporary file and leaves the file', () => {
    const d = dir(), f = path.join(d, 'a.txt');
    fs.writeFileSync(f, 'one\n');
    const io = { ...fs, renameSync: () => { throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }); } } as any;
    expect(() => replaceFile(f, 'two\n', io)).toThrow(/EXDEV/);
    expect(fs.readFileSync(f, 'utf8')).toBe('one\n');
    expect(fs.readdirSync(d)).toEqual(['a.txt']);
  });

  it('new files are made as before', async () => {
    const d = dir();
    expect(await new Workspace(d, yes, { autoApprove: true }).write('src/new.ts', 'x\n')).toBe('Done: create src/new.ts.');
    expect(fs.readFileSync(path.join(d, 'src/new.ts'), 'utf8')).toBe('x\n');
    expect(fs.readdirSync(path.join(d, 'src'))).toEqual(['new.ts']);
  });
});
