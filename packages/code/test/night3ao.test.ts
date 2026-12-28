// NIGHT-3ao: paths as a terminal pastes them. A file dragged into the terminal arrives as My\ Project/a\ b.ts or in
// quotes, or the user pastes a file:// address; the model passes it on as typed, and r0 code said it did not exist.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Workspace, unpasted } from '../src/tools.ts';

const posix = process.platform !== 'win32';
const ws = () => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r0ao-')));
  fs.mkdirSync(path.join(d, 'My Project')); fs.writeFileSync(path.join(d, 'My Project', 'a b.ts'), 'x\n');
  fs.writeFileSync(path.join(d, "it's (1).txt"), 'y\n');
  return { d, w: new Workspace(d, async () => true) };
};

describe('NIGHT-3ao', () => {
  it('quoted, escaped and file:// paths read the file they name', async () => {
    const { d, w } = ws();
    const forms = ["'My Project/a b.ts'", '"My Project/a b.ts"', `'${path.join(d, 'My Project', 'a b.ts')}'`, pathToFileURL(path.join(d, 'My Project', 'a b.ts')).href];
    if (posix) forms.push('My\\ Project/a\\ b.ts', `${d}/My\\ Project/a\\ b.ts`);
    for (const p of forms) expect(await w.call('read_file', { path: p }), p).toBe('x\n');
    if (posix) expect(await w.call('read_file', { path: "it\\'s\\ \\(1\\).txt" })).toBe('y\n');
  });

  it('a new file goes into the folder the pasted path names, not a folder named with the quote', async () => {
    const { d, w } = ws();
    await w.call('write_file', { path: "'My Project/new.ts'", content: 'n\n' });
    expect(fs.readFileSync(path.join(d, 'My Project', 'new.ts'), 'utf8')).toBe('n\n');
    expect(fs.readdirSync(d).some((n) => n.startsWith("'"))).toBe(false);
  });

  it('the project-folder rule still holds, and a name that really has the characters wins', async () => {
    const { d, w } = ws();
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'r0ao-out-')); fs.writeFileSync(path.join(other, 'x.txt'), 'z\n');
    await expect(w.call('read_file', { path: `'${path.join(other, 'x.txt')}'` })).rejects.toThrow(/is outside the project folder/);
    fs.writeFileSync(path.join(d, "'q'"), 'real\n');
    expect(await w.call('read_file', { path: "'q'" })).toBe('real\n');
  });

  it('unpasted', () => {
    expect(unpasted('src/a.ts')).toBeUndefined();
    expect(unpasted(' "src/a.ts" ')).toBe('src/a.ts');
    if (posix) expect(unpasted('My\\ Dir/x\\&y.ts')).toBe('My Dir/x&y.ts');
    expect(unpasted('file:///tmp/a%20b.ts')).toBe(posix ? '/tmp/a b.ts' : unpasted('file:///tmp/a%20b.ts'));
  });
});
