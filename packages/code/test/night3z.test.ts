// NIGHT-3z: an edit whose old_text appears more than once names the lines, so the model can widen it at the right place.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, hitLines, linesText, nearMatch } from '../src/tools.ts';

const ws = (text: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0c-3z-'));
  fs.writeFileSync(path.join(d, 'a.ts'), text);
  const asked: string[] = [];
  return { d, asked, w: new Workspace(d, async (q) => { asked.push(q.title); return true; }) };
};
const fails = async (w: Workspace, t: string, a: any) => { try { await w.call(t, a); } catch (e: any) { return e.message as string; } return 'no error'; };

describe('NIGHT-3z', () => {
  it('lines of each place, not overlapping', () => {
    expect(hitLines('x\nreturn 1\ny\n\nreturn 1\n', 'return 1')).toEqual([2, 5]);
    expect(hitLines('aaaa', 'aa')).toEqual([1, 1]);
    expect(hitLines('a\r\nb a\r\n', 'a')).toEqual([1, 2]);
    expect(linesText([3, 9])).toBe('at lines 3 and 9');
    expect(linesText([1, 2, 3])).toBe('at lines 1, 2 and 3');
    expect(linesText(Array.from({ length: 13 }, (_, i) => i + 1))).toBe('at lines 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 and 3 more');
  });
  it('edit_file names the lines, changes nothing and asks nothing', async () => {
    const text = 'function a() {\n  return 1;\n}\nfunction b() {\n  return 1;\n}\n';
    const { w, d, asked } = ws(text);
    expect(await fails(w, 'edit_file', { path: 'a.ts', old_text: '  return 1;', new_text: '  return 2;' }))
      .toBe('old_text appears 2 times, at lines 2 and 5. Nothing was changed. Add a line above or below it that differs between these places (read_file with start_line and end_line shows them), so it appears once.');
    expect(fs.readFileSync(path.join(d, 'a.ts'), 'utf8')).toBe(text); expect(asked).toEqual([]);
    // widened as the message says: made
    expect(await w.call('edit_file', { path: 'a.ts', old_text: 'function b() {\n  return 1;', new_text: 'function b() {\n  return 2;' })).not.toMatch(/appears/);
    expect(fs.readFileSync(path.join(d, 'a.ts'), 'utf8')).toBe(text.replace(/b\(\) \{\n  return 1/, 'b() {\n  return 2'));
  });
  it('CRLF files count lines the same; the line-end-spaces case names them too', async () => {
    const { w } = ws('x\r\nok\r\ny\r\nok\r\n');
    expect(await fails(w, 'edit_file', { path: 'a.ts', old_text: 'ok\n', new_text: 'no\n' })).toMatch(/^old_text appears 2 times, at lines 2 and 4\./);
    expect(nearMatch('a \nb\nq\na\nb\n', 'a\nb', 'z').why).toMatch(/^old_text appears 2 times \(when spaces at line ends are not counted\), at lines 1 and 4\. Nothing was changed\. Add a line/);
  });
});
