// NIGHT-3ag: the npm bin (src/start.cjs) checks the Node version before it loads the program. Measured with npx on
// 2026-12-28: Node 18 got 'Enclave check did not pass: Cannot read properties of undefined (reading getRandomValues)',
// Node 16 'fetch is not defined', Node 12 a SyntaxError; now one plain sentence naming the version and the fix.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const START = path.join(__dirname, '../src/start.cjs');

// the starter next to a stand-in program, run as if Node were `version` (a preload changes process.versions.node)
function run(version: string, args: string[] = []) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3ag-'));
  fs.copyFileSync(START, path.join(d, 'r0-code.cjs'));
  fs.writeFileSync(path.join(d, 'r0-code.mjs'), "console.log('program ' + process.argv.slice(2).join(' '));\n");
  fs.writeFileSync(path.join(d, 'fake.cjs'), `Object.defineProperty(process, 'versions', { value: Object.assign({}, process.versions, { node: ${JSON.stringify(version)} }) });\n`);
  const r = spawnSync(process.execPath, ['--require', path.join(d, 'fake.cjs'), path.join(d, 'r0-code.cjs'), ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe('NIGHT-3ag: the Node version is checked before r0 code starts', () => {
  it('stops below Node 20 with the version, the fix and that nothing happened', () => {
    for (const v of ['18.20.8', '16.20.2', '12.22.12', '10.24.1']) {
      const r = run(v, ['--version']);
      expect(r.code, v).toBe(1);
      expect(r.out, v).toBe('');
      expect(r.err).toBe(`r0 code needs Node.js 22 or newer, and this computer has Node.js ${v}.\nInstall Node.js 22 (LTS) from https://nodejs.org (or: nvm install 22), then run the same command again.\nNothing was read or sent.\n`);
    }
  });
  it('Node 20 and 21 start with a one-line note; 22 and newer without one; arguments pass through', () => {
    const r20 = run('20.20.2', ['--version']);
    expect(r20.code).toBe(0);
    expect(r20.err).toBe('Note: r0 code is tested on Node.js 22 and newer; this is 20.20.2.\n');
    expect(r20.out).toBe('program --version\n');
    for (const v of ['22.24.0', '24.1.0', '26.0.0']) {
      const r = run(v, ['my project', '--plan']);
      expect([r.code, r.err, r.out], v).toEqual([0, '', 'program my project --plan\n']);
    }
  });
  it('a program that cannot load is reported with exit code 1', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3ag-'));
    fs.copyFileSync(START, path.join(d, 'r0-code.cjs'));
    const r = spawnSync(process.execPath, [path.join(d, 'r0-code.cjs')], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/r0-code\.mjs/);
  });
  it('stays in syntax old Nodes can read (they must reach the message)', () => {
    const src = fs.readFileSync(START, 'utf8').split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
    for (const modern of ['=>', '`', '?.', '??', 'const ', 'let ', 'class ', '...']) expect(src.includes(modern), modern).toBe(false);
    expect(src).not.toMatch(/^\s*import[\s(]/m);
  });
  it('build.mjs writes the starter next to the program', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3ag-b-'));
    const b = spawnSync(process.execPath, [path.join(__dirname, '../build.mjs'), path.join(d, 'r0-code.mjs')], { encoding: 'utf8' });
    expect(b.status, b.stderr).toBe(0);
    expect(fs.readFileSync(path.join(d, 'r0-code.cjs'), 'utf8')).toBe(fs.readFileSync(START, 'utf8'));
  });
});
