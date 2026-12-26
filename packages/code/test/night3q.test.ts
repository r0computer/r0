// NIGHT-3q: edit_file with old_text that differs from the file only in spaces at line ends or in indentation.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, nearMatch } from '../src/tools.ts';

const ws = (files: Record<string, string>) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0c-3q-'));
  for (const [k, v] of Object.entries(files)) fs.writeFileSync(path.join(d, k), v);
  const asked: string[] = [];
  return { d, asked, w: new Workspace(d, async (q) => { asked.push(q.title); return true; }) };
};

describe('NIGHT-3q: edits that miss only by whitespace', () => {
  it('spaces at line ends: the edit is made in that one place, after the usual yes', async () => {
    const { d, w, asked } = ws({ 'a.js': 'function f() {   \n  return 1;\n}\n' });
    await w.call('edit_file', { path: 'a.js', old_text: 'function f() {\n  return 1;\n', new_text: 'function f() {\n  return 2;\n' });
    expect(fs.readFileSync(path.join(d, 'a.js'), 'utf8')).toBe('function f() {\n  return 2;\n}\n');
    expect(asked).toHaveLength(1);
  });
  it('the other way round, and Windows line ends are kept', () => {
    expect(nearMatch('a\r\nb\r\nc\r\n', 'a  \nb\t\n', 'x\ny\n').text).toBe('x\r\ny\r\nc\r\n');
  });
  it('only the indentation differs: nothing changed, the lines are quoted as the file has them', async () => {
    const src = 'def f():\n\tif x:\n\t\treturn 1\n';
    const { d, w } = ws({ 'a.py': src });
    await expect(w.call('edit_file', { path: 'a.py', old_text: '    if x:\n        return 1', new_text: '    if x:\n        return 2' }))
      .rejects.toThrow('lines 2-3 match it except for the indentation (the file indents with tabs). Nothing was changed. Use those lines as the file has them:\n\tif x:\n\t\treturn 1');
    expect(fs.readFileSync(path.join(d, 'a.py'), 'utf8')).toBe(src);
  });
  it('several near places, or nothing near: no edit, plain reasons', () => {
    expect(nearMatch('a \nb\na\nb\n', 'a\nb', 'z').why).toMatch(/appears 2 times \(when spaces at line ends are not counted\)/);
    expect(nearMatch('  a\n    a\n', 'a', 'z').why).toMatch(/matches 2 places when indentation is not counted/);
    expect(nearMatch('hello\n', 'world', 'z')).toEqual({ why: 'old_text was not found; read the file again' });
    expect(nearMatch('hello world\n', 'lo wor', 'z').text).toBeUndefined(); // part of a line is never matched loosely
  });
});
