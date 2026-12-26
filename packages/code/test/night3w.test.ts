// NIGHT-3w: writes aimed at folders, write_file without content, and a line range given the wrong way round.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../src/tools.ts';

const ws = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0c-3w-'));
  fs.mkdirSync(path.join(d, 'src')); fs.writeFileSync(path.join(d, 'src/a.ts'), 'one\ntwo\nthree\nfour\n');
  const asked: string[] = [];
  return { d, asked, w: new Workspace(d, async (q) => { asked.push(q.title); return true; }) };
};
const fails = async (w: Workspace, t: string, a: any) => { try { await w.call(t, a); } catch (e: any) { return e.message as string; } return 'no error'; };

describe('NIGHT-3w', () => {
  it('write_file without content keeps the file and asks nothing', async () => {
    const { w, d, asked } = ws();
    expect(await fails(w, 'write_file', { path: 'src/a.ts' })).toMatch(/^write_file came without content \(the call may have been cut off at the output limit\), so src\/a\.ts was not written\. Nothing was written\./);
    expect(fs.readFileSync(path.join(d, 'src/a.ts'), 'utf8')).toBe('one\ntwo\nthree\nfour\n'); expect(asked).toEqual([]);
    expect(await w.call('write_file', { path: 'src/empty.txt', content: '' })).toMatch(/^Done: create/); // an empty file on purpose is fine
  });
  it('a folder or an empty path is named, not EISDIR', async () => {
    const { w } = ws();
    expect(await fails(w, 'write_file', { path: 'src', content: 'x' })).toBe('src is a folder, not a file. Nothing was written. Give a file path inside it.');
    expect(await fails(w, 'edit_file', { path: 'src/', old_text: 'a', new_text: 'b' })).toMatch(/^src is a folder/);
    expect(await fails(w, 'write_file', { path: ' ', content: 'x' })).toMatch(/^path is empty/);
  });
  it('a range the wrong way round says so, not a wrong line count', async () => {
    const { w } = ws();
    expect(await w.call('read_file', { path: 'src/a.ts', start_line: 3, end_line: 1 })).toBe('(start_line 3 is after end_line 1, so nothing was read; ask for lines 1-3)');
    expect(await w.call('read_file', { path: 'src/a.ts', start_line: 2, end_line: 3 })).toBe('2: two\n3: three');
    expect(await w.call('read_file', { path: 'src/a.ts', start_line: 9, end_line: 12 })).toMatch(/the file has 4 lines/);
  });
});
