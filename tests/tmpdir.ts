// One temporary folder per test run, so that test files leave nothing behind in /tmp.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export default function setup() {
  const before = process.env.TMPDIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-vitest-'));
  process.env.TMPDIR = dir; // workers start later and inherit it
  return () => {
    if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before;
    fs.rmSync(dir, { recursive: true, force: true });
  };
}
