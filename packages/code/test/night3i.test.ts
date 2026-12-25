// NIGHT-3i: a file saved by the user's editor while r0 code's "Allow?" question is open is not overwritten.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, type Ask } from '../src/tools.ts';

const dir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3i-')); fs.writeFileSync(path.join(d, 'a.txt'), 'one\ntwo\n'); return d; };
/** Says yes, after "the editor" saved the file while the question was shown. */
const editorSaves = (f: string, text: string | null): Ask => async () => { if (text === null) fs.rmSync(f); else fs.writeFileSync(f, text); return true; };

describe('NIGHT-3i: the file changed while the user was asked', () => {
  it('edit: the editor\'s save is kept, nothing written, the model is told to read again, nothing to undo', async () => {
    const d = dir(), f = path.join(d, 'a.txt');
    const ws = new Workspace(d, editorSaves(f, 'one\ntwo\nthree (typed in the editor)\n'));
    const r = await ws.edit('a.txt', 'two', 'TWO');
    expect(r).toMatch(/^a\.txt changed on disk while the user was being asked \(saved in an editor\?\), so the change shown was not written\. Nothing was written\. Read the file again/);
    expect(fs.readFileSync(f, 'utf8')).toBe('one\ntwo\nthree (typed in the editor)\n');
    expect(ws.undo()).toBe('Nothing to undo.');
  });
  it('write over a file, and create where a file appeared or a file deleted meanwhile', async () => {
    const d = dir(), f = path.join(d, 'a.txt'), g = path.join(d, 'new.txt');
    expect(await new Workspace(d, editorSaves(f, 'saved\n')).write('a.txt', 'replaced\n')).toMatch(/changed on disk/);
    expect(fs.readFileSync(f, 'utf8')).toBe('saved\n');
    expect(await new Workspace(d, editorSaves(g, 'made by the user\n')).write('new.txt', 'from the model\n')).toMatch(/changed on disk/);
    expect(fs.readFileSync(g, 'utf8')).toBe('made by the user\n');
    expect(await new Workspace(d, editorSaves(g, null)).edit('new.txt', 'made', 'MADE')).toMatch(/changed on disk/);
    expect(fs.existsSync(g)).toBe(false);
  });
  it('unchanged files are written as before, and undo works', async () => {
    const d = dir(), f = path.join(d, 'a.txt');
    const ws = new Workspace(d, async () => true);
    expect(await ws.edit('a.txt', 'two', 'TWO')).toBe('Done: edit a.txt.');
    expect(fs.readFileSync(f, 'utf8')).toBe('one\nTWO\n');
    ws.undo();
    expect(fs.readFileSync(f, 'utf8')).toBe('one\ntwo\n');
  });
});
