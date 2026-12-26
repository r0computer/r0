// NIGHT-3s: write_file with a placeholder line ("// ... rest of the code unchanged") instead of code is not written.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, placeholderLine } from '../src/tools.ts';

describe('NIGHT-3s: placeholder lines in a whole-file write', () => {
  it('is refused without asking, and the file keeps all its lines', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0c-3s-')), asked: string[] = [];
    const w = new Workspace(d, async (q) => { asked.push(q.title); return true; });
    const src = 'import a from "a";\n\nexport function f() {\n  return 1;\n}\n\nexport function g() {\n  return 2;\n}\n';
    fs.writeFileSync(path.join(d, 'm.ts'), src);
    const r = await w.call('write_file', { path: 'm.ts', content: 'import a from "a";\n\nexport function f() {\n  return 3;\n}\n\n// ... rest of the code unchanged\n' });
    expect(r).toMatch(/^Not written: the new text of m\.ts has a placeholder line instead of code \("\/\/ \.\.\. rest of the code unchanged"\).*Use edit_file/);
    expect(asked).toEqual([]); expect(fs.readFileSync(path.join(d, 'm.ts'), 'utf8')).toBe(src);
    expect(await w.call('write_file', { path: 'new.ts', content: '// ... rest goes here\n' })).toMatch(/^Done: create/); // a new file loses nothing
  });
  it('finds the usual forms', () => {
    for (const l of ['// ... rest of the code unchanged', '  // ...existing code...', '# ... (rest of the file)', '/* ... */', '    // ...', '<!-- ... remaining content ... -->', '# existing imports remain the same', '// other methods unchanged', '{/* ... other fields ... */}', '-- rest of the query unchanged', '    # … rest of the tests'])
      expect(placeholderLine(`x\n${l}\ny`, 'x\ny'), l).toBe(l);
  });
  it('leaves real comments, and placeholder lines the file already had', () => {
    for (const l of ['// keep existing behaviour for old clients', '# rest of the arguments are passed through to git', '// TODO: handle the remaining cases', '/* eslint-disable */', '// see https://example.org/...', '# loading...', 'const s = "...";', '// the same as above but for Windows', 'print("rest of the code unchanged")'])
      expect(placeholderLine(`x\n${l}\n`, 'x\n'), l).toBeUndefined();
    expect(placeholderLine('a\n// ...\nb', 'a\n// ...\nb\nc')).toBeUndefined();
  });
});
