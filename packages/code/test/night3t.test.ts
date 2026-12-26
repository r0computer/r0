// NIGHT-3t: a whole-file write keeps the byte order mark and the last line end the file had.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../src/tools.ts';

const ws = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0c-3t-')), details: string[] = [];
  const w = new Workspace(d, async (q) => { details.push(q.detail ?? ''); return true; });
  const put = (n: string, t: string) => fs.writeFileSync(path.join(d, n), t);
  const get = (n: string) => fs.readFileSync(path.join(d, n), 'utf8');
  return { w, put, get, details };
};

describe('NIGHT-3t: BOM and final line end in a whole-file write', () => {
  it('keeps a final newline the model left out, and the diff shows only the real change', async () => {
    const { w, put, get, details } = ws();
    put('a.txt', 'one\ntwo\n');
    expect(await w.call('write_file', { path: 'a.txt', content: 'one\nthree' })).toMatch(/^Done: replace/);
    expect(get('a.txt')).toBe('one\nthree\n');
    expect(details[0]).not.toMatch(/No newline/i);
  });
  it('keeps CRLF line ends at the end, also for a one-line text', async () => {
    const { w, put, get } = ws();
    put('b.txt', 'one\r\ntwo\r\n');
    await w.call('write_file', { path: 'b.txt', content: 'one\nthree' });
    expect(get('b.txt')).toBe('one\r\nthree\r\n');
    put('c.txt', 'x\r\n');
    await w.call('write_file', { path: 'c.txt', content: 'y' });
    expect(get('c.txt')).toBe('y\r\n');
  });
  it('keeps a UTF-8 byte order mark', async () => {
    const { w, put, get } = ws();
    put('d.cs', '\uFEFFclass A {}\n');
    await w.call('write_file', { path: 'd.cs', content: 'class B {}\n' });
    expect(fs.readFileSync(path.join(w.root, 'd.cs')).subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(get('d.cs')).toBe('\uFEFFclass B {}\n');
    await w.call('write_file', { path: 'd.cs', content: '\uFEFFclass C {}\n' });
    expect(get('d.cs')).toBe('\uFEFFclass C {}\n'); // not doubled
  });
  it('writes as given when the file had neither, and for new files', async () => {
    const { w, put, get } = ws();
    put('e.txt', 'no end');
    await w.call('write_file', { path: 'e.txt', content: 'still none' });
    expect(get('e.txt')).toBe('still none');
    await w.call('write_file', { path: 'f.txt', content: 'new' });
    expect(get('f.txt')).toBe('new');
    put('g.txt', 'x\n');
    expect(await w.call('write_file', { path: 'g.txt', content: 'x' })).toMatch(/^No change/);
  });
});
