// NIGHT-3ai: write_file of a file that changed on disk after r0 code last read it (the user saved it in an editor, a
// command or /format changed it) would replace it from the older text and lose that change; it is refused, edit_file
// still works, and a file read again (or never read) is written as before.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, type Ask } from '../src/tools.ts';

const yes: Ask = async () => true;
const dir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-3ai-')); fs.writeFileSync(path.join(d, 'app.ts'), 'const a = 1;\nconst b = 2;\n'); return d; };

describe('NIGHT-3ai: write_file after the file changed on disk', () => {
  it('refuses with a plain reason and leaves the user\'s change, also with autoApprove', async () => {
    const d = dir(), f = path.join(d, 'app.ts'), ws = new Workspace(d, yes, { autoApprove: true });
    await ws.read('app.ts');
    fs.writeFileSync(f, 'const a = 1;\nconst b = 2;\nconst userAdded = 3;\n'); // saved in the editor
    const r = await ws.write('app.ts', 'const a = 10;\nconst b = 2;\n');
    expect(r).toMatch(/^Not written: app\.ts changed on disk after r0 code last read it \(saved in an editor, or changed by a command or \/format\)/);
    expect(r).toContain('Nothing was written. Read the file again');
    expect(fs.readFileSync(f, 'utf8')).toContain('userAdded');
    expect(ws.history).toHaveLength(0);
  });
  it('a line range read counts as a read of the file', async () => {
    const d = dir(), f = path.join(d, 'app.ts'), ws = new Workspace(d, yes);
    await ws.read('app.ts', 1, 1);
    fs.appendFileSync(f, '// later\n');
    expect(await ws.write('app.ts', 'x\n')).toMatch(/^Not written/);
  });
  it('read again, then the write goes through', async () => {
    const d = dir(), f = path.join(d, 'app.ts'), ws = new Workspace(d, yes);
    await ws.read('app.ts');
    fs.appendFileSync(f, '// later\n');
    await ws.read('app.ts');
    expect(await ws.write('app.ts', 'const a = 1;\nconst b = 2;\n// later\nconst c = 3;\n')).toBe('Done: replace app.ts.');
  });
  it('edit_file still works on the changed file (it matches the current text)', async () => {
    const d = dir(), f = path.join(d, 'app.ts'), ws = new Workspace(d, yes);
    await ws.read('app.ts');
    fs.appendFileSync(f, '// later\n');
    expect(await ws.edit('app.ts', 'const a = 1;', 'const a = 10;')).toBe('Done: edit app.ts.');
    expect(fs.readFileSync(f, 'utf8')).toBe('const a = 10;\nconst b = 2;\n// later\n');
    // and r0 code's own write counts as known content: a second whole-file write is not refused
    expect(await ws.write('app.ts', 'const a = 11;\nconst b = 2;\n// later\n')).toBe('Done: replace app.ts.');
  });
  it('two writes in a row and a write after /undo are not refused', async () => {
    const d = dir(), ws = new Workspace(d, yes);
    await ws.read('app.ts');
    expect(await ws.write('app.ts', 'one\n')).toBe('Done: replace app.ts.');
    expect(await ws.write('app.ts', 'two\n')).toBe('Done: replace app.ts.');
    expect(ws.undo()).toMatch(/^Undone/);
    expect(await ws.write('app.ts', 'three\n')).toBe('Done: replace app.ts.');
  });
  it('a file never read, and a new file, are written as before', async () => {
    const d = dir(), ws = new Workspace(d, yes);
    expect(await ws.write('app.ts', 'fresh\n')).toBe('Done: replace app.ts.');
    expect(await ws.write('new.ts', 'x\n')).toBe('Done: create new.ts.');
  });
  it('a file deleted after reading is created again without a refusal', async () => {
    const d = dir(), f = path.join(d, 'app.ts'), ws = new Workspace(d, yes);
    await ws.read('app.ts');
    fs.rmSync(f);
    expect(await ws.write('app.ts', 'back\n')).toBe('Done: create app.ts.');
  });
});
