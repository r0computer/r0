// NIGHT-3o: search says when it took a regular expression literally, and offers lines that differ only in letter case.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, regexHint } from '../src/tools.ts';

const ws = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3o-'));
  fs.writeFileSync(path.join(d, 'a.ts'), 'export function parseConfig(x) {\n  return x;\n}\nconst MAX_SIZE = 3;\n');
  return new Workspace(d, async () => true);
};

describe('NIGHT-3o: search and patterns', () => {
  it('exact hits are as before, with no note', () => {
    expect(ws().search('parseConfig', '.')).toBe('a.ts:1: export function parseConfig(x) {');
  });
  it('a regular expression gets no hits and a note naming a plain piece', () => {
    const r = ws().search('function\\s+parseConfig', '.');
    expect(r).toBe('no match\n(search takes plain text, not a regular expression: "function\\s+parseConfig" was searched letter for letter. Search for a plain piece instead, such as "parseConfig", or run grep -E with run_command.)');
    expect(ws().search('parseConfig|loadConfig', '.')).toMatch(/^no match\n\(search takes plain text.*such as "parseConfig"/);
  });
  it('lines that differ only in letter case are offered as such', () => {
    expect(ws().search('max_size', '.')).toBe('no exact match for "max_size"; these lines match when letter case is ignored:\na.ts:4: const MAX_SIZE = 3;');
  });
  it('ordinary text with dots, brackets or a dollar alone is not called a pattern', () => {
    for (const t of ['console.log', 'a.b.c', 'arr[0]', 'price $', 'foo()', 'x || y', 'C++', 'what?', 'a|b'.replace('|', ' | ')]) expect(regexHint(t), t).toBe('');
    for (const t of ['foo|bar', '\\d+', 'a.*b', '^import', 'end$', '[A-Z]+', '(?:x)', 'get\\w+']) expect(regexHint(t), t).not.toBe('');
  });
});
