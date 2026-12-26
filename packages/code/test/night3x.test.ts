// NIGHT-3x: a search hit in a long line shows the part around the match.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, around } from '../src/tools.ts';

describe('NIGHT-3x: search hits in long lines', () => {
  it('a match deep in a minified line is shown, with its column', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0c-3x-'));
    const line = 'var a=1;'.repeat(2000) + 'function findMe(){return 42}' + ';b=2'.repeat(500);
    fs.writeFileSync(path.join(d, 'bundle.min.js'), line + '\nshort findMe line\n');
    const r = await new Workspace(d, async () => true).call('search', { text: 'findMe' });
    const [first, second] = r.split('\n');
    expect(first).toMatch(/^bundle\.min\.js:1: ….*var a=1;function findMe\(\)\{return 42\}.*… \(column 16010 of 18028\)$/);
    expect(first.length).toBeLessThan(300);
    expect(second).toBe('bundle.min.js:2: short findMe line');
  });
  it('short lines are unchanged; a match at the start or end keeps the edge', () => {
    expect(around('abc', 1, 1)).toBe('abc');
    const l = 'x'.repeat(500);
    expect(around(l, 0, 1)).toBe('x'.repeat(200) + '… (column 1 of 500)');
    expect(around(l, 499, 1)).toBe('…' + 'x'.repeat(200) + ' (column 500 of 500)');
    expect(around(l, 100, 300)).toBe('…' + 'x'.repeat(360) + '… (column 101 of 500)');
  });
});
