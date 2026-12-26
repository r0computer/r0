// NIGHT-3p: "~/..." paths mean the home folder, as in a shell, never a folder named "~" inside the project.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../src/tools.ts';

const yes = async () => true;
describe('NIGHT-3p: paths with ~', () => {
  it('a ~ path outside the project is refused and no "~" folder appears', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3p-'));
    const ws = new Workspace(d, yes, { autoApprove: true });
    await expect(ws.write('~/notes.txt', 'x\n')).rejects.toThrow(/is outside the project folder/);
    await expect(ws.read('~/.bashrc')).rejects.toThrow(/is outside the project folder/);
    expect(fs.existsSync(path.join(d, '~'))).toBe(false);
  });
  it('a ~ path that leads into the project works', async () => {
    const home = os.homedir();
    let d: string;
    try { d = fs.mkdtempSync(path.join(home, '.r0n3p-')); } catch { return; } // a home folder that cannot be written
    try {
      fs.writeFileSync(path.join(d, 'a.txt'), 'one\n');
      const ws = new Workspace(d, yes, { autoApprove: true });
      const rel = '~/' + path.relative(home, d).split(path.sep).join('/') + '/a.txt';
      expect(await ws.read(rel)).toBe('one\n');
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
  });
  it('a name that only starts with ~ (~notes.txt, ~$doc.docx) is a file in the project as before', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3p-'));
    expect(await new Workspace(d, yes, { autoApprove: true }).write('~notes.txt', 'x\n')).toBe('Done: create ~notes.txt.');
    expect(fs.existsSync(path.join(d, '~notes.txt'))).toBe(true);
  });
});
