// NIGHT-3r: a big file read without a line range ends at a whole line and says from which line to go on.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../src/tools.ts';

describe('NIGHT-3r: where a cut read ends', () => {
  it('ends at a whole line, names the lines, and start_line from there reads on without a gap', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0c-3r-')), w = new Workspace(d, async () => true);
    const lines = Array.from({ length: 30_000 }, (_, i) => `line ${i + 1} ${'x'.repeat(i % 7)}`);
    fs.writeFileSync(path.join(d, 'big.txt'), lines.join('\n') + '\n');
    const t = await w.read('big.txt'), m = /\(cut: lines 1-(\d+) of a (\d+)-byte file; read on with start_line (\d+)/.exec(t)!;
    const n = Number(m[1]);
    expect(Number(m[3])).toBe(n + 1);
    expect(t.split('\n').at(-2)).toBe(lines[n - 1]); // the last shown line is whole
    expect(await w.read('big.txt', n + 1, n + 1)).toBe(`${n + 1}: ${lines[n]}`);
  });
  it('one long line (minified): says so', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0c-3r-')), w = new Workspace(d, async () => true);
    fs.writeFileSync(path.join(d, 'app.min.js'), 'var a=1;'.repeat(40_000));
    expect(await w.read('app.min.js')).toMatch(/\n\(cut: the first 200000 characters of a 320000-byte file that is one long line here, minified or data; search it/);
  });
  it('a file that fits is unchanged', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0c-3r-')), w = new Workspace(d, async () => true);
    fs.writeFileSync(path.join(d, 'a.txt'), 'hello\nworld\n');
    expect(await w.read('a.txt')).toBe('hello\nworld\n');
  });
});
