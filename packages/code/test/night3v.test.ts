// NIGHT-3v: a path that does not exist is named as given, with similar names, and never as Node's absolute ENOENT.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, editDistance } from '../src/tools.ts';

const ws = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0c-3v-'));
  fs.mkdirSync(path.join(d, 'src/lib'), { recursive: true });
  fs.writeFileSync(path.join(d, 'src/util.ts'), 'x\n'); fs.writeFileSync(path.join(d, 'src/lib/date.js'), 'd\n'); fs.writeFileSync(path.join(d, 'README.md'), 'r\n');
  return { d, w: new Workspace(d, async () => true, { autoApprove: true }) };
};
const fails = async (w: Workspace, t: string, a: any) => { try { await w.call(t, a); } catch (e: any) { return e.message as string; } return 'no error'; };

describe('NIGHT-3v: missing paths', () => {
  it('names similar files: a typo, another extension', async () => {
    const { w, d } = ws();
    const m = await fails(w, 'read_file', { path: 'src/utils.ts' });
    expect(m).toBe('src/utils.ts does not exist. Nothing was read or changed. Similar name there: src/util.ts.');
    expect(m).not.toContain(d); expect(m).not.toMatch(/ENOENT/);
    expect(await fails(w, 'edit_file', { path: 'src/lib/date.ts', old_text: 'd', new_text: 'e' })).toMatch(/Similar name there: src\/lib\/date\.js\.$/);
  });
  it('a missing folder names the nearest one that exists', async () => {
    const { w } = ws();
    expect(await fails(w, 'read_file', { path: 'src/helpers/x.ts' })).toBe('src/helpers/x.ts does not exist. Nothing was read or changed. The folder src/helpers does not exist either; the nearest one that does is src. No similar name in src: list_files shows what is there.');
    expect(await fails(w, 'list_files', { path: 'scr' })).toMatch(/^scr does not exist\. .*Similar name there: src\.$/);
    expect(await fails(w, 'search', { text: 'x', path: 'nope' })).toMatch(/No similar name in the project folder/);
  });
  it('list_files on a file says so; existing paths and new files work as before', async () => {
    const { w } = ws();
    expect(await w.call('list_files', { path: 'src/util.ts' })).toBe('src/util.ts is a file, not a folder: read_file reads it.');
    expect(await w.call('read_file', { path: 'src/util.ts' })).toContain('x');
    expect(await w.call('write_file', { path: 'src/new/thing.ts', content: 'n\n' })).toMatch(/^Done: create/);
    expect(await w.call('search', { text: 'x', path: 'src' })).toContain('src/util.ts');
  });
  it('edit distance', () => {
    expect(editDistance('utils.ts', 'util.ts')).toBe(1); expect(editDistance('abc', 'abc')).toBe(0); expect(editDistance('scr', 'src')).toBe(1); expect(editDistance('a', 'abcdefg')).toBe(9);
  });
});
