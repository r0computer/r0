// NIGHT-3y: search says how many hits there are past the first 100, and a path naming one file searches that file only.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../src/tools.ts';

describe('NIGHT-3y: search counts and single files', () => {
  it('more than 100 hits: the first 100 and how many in all', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0c-3y-'));
    for (let f = 0; f < 5; f++) fs.writeFileSync(path.join(d, `m${f}.ts`), Array.from({ length: 50 }, (_, i) => `oldName(${i});`).join('\n'));
    const r = await new Workspace(d, async () => true).call('search', { text: 'oldName' });
    const lines = r.split('\n');
    expect(lines.filter((l) => /^m\d\.ts:\d+: /.test(l)).length).toBe(100);
    expect(lines.at(-1)).toBe('(100 of 250 matching lines shown, in 5 files: search a longer text or a smaller folder for the rest)');
  });
  it('100 or fewer: no note', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0c-3y-'));
    fs.writeFileSync(path.join(d, 'a.ts'), 'x\nneedle\n');
    expect(await new Workspace(d, async () => true).call('search', { text: 'needle' })).toBe('a.ts:2: needle');
  });
  it('a file path searches that file, not its folder', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0c-3y-'));
    fs.mkdirSync(path.join(d, 'src'));
    fs.writeFileSync(path.join(d, 'src/a.ts'), 'needle a\n'); fs.writeFileSync(path.join(d, 'src/b.ts'), 'needle b\n');
    const w = new Workspace(d, async () => true);
    expect(await w.call('search', { text: 'needle', path: 'src/a.ts' })).toBe('src/a.ts:1: needle a');
    expect((await w.call('search', { text: 'needle', path: 'src' })).split('\n').sort()).toEqual(['src/a.ts:1: needle a', 'src/b.ts:1: needle b']);
  });
});
