// NIGHT-3j: a command that leaves something running in the background (`npm run dev &`) returns when it ends, not at
// the time limit; what it left running is stopped and the model is told. Output split inside a character stays whole.
import { describe, it, expect } from 'vitest';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { runShell, BACKGROUND_GRACE_MS } from '../src/tools.ts';

const posix = process.platform !== 'win32';
const alive = (tag: string) => { try { return execSync(`pgrep -f "[${tag[0]}]${tag.slice(1)}"`).toString().trim() !== ''; } catch { return false; } };

describe('NIGHT-3j background programs and split characters', () => {
  it.runIf(posix)('a background job: back after the grace, not the time limit; the job is stopped; said plainly', async () => {
    const tag = 'r0n3j' + process.pid;
    const t = Date.now();
    const r = await runShell(`sh -c 'sleep 30; : ${tag}' & echo started`, os.tmpdir(), 20_000);
    const ms = Date.now() - t;
    expect(ms).toBeLessThan(BACKGROUND_GRACE_MS + 3000);
    expect(r).toMatch(/^exit code 0\nstarted\n/);
    expect(r).toMatch(/something it started was still running in the background; r0 code stopped it/);
    expect(r).not.toMatch(/stopped after/);
    await new Promise((res) => setTimeout(res, 300));
    expect(alive(tag)).toBe(false);
  });
  it.runIf(posix)('start, use and stop in one command: no note; output that came within the grace is kept', async () => {
    const r = await runShell(`(sleep 0.2; echo late) & echo now; wait`, os.tmpdir(), 20_000);
    expect(r).toBe('exit code 0\nnow\nlate\n');
    const r2 = await runShell(`(sleep 0.5; echo after) & echo first`, os.tmpdir(), 20_000);
    expect(r2).toMatch(/first\n[\s\S]*after/);
  });
  it('an ordinary command: unchanged, exit code kept', async () => {
    expect(await runShell('echo hi', os.tmpdir(), 20_000)).toBe('exit code 0\nhi\n');
    expect(await runShell('exit 3', os.tmpdir(), 20_000)).toBe('exit code 3\n');
  });
  it.runIf(posix)('a character split between two pieces of output stays whole', async () => {
    // "é" is c3 a9: written in two pieces with a pause, so they arrive as two chunks
    const r = await runShell(`printf '\\303'; sleep 0.3; printf '\\251 ok\\n'`, os.tmpdir(), 20_000);
    expect(r).toBe('exit code 0\né ok\n');
    expect(r).not.toContain('\uFFFD');
  });
  it.runIf(posix)('the time limit still stops a command that does not end', async () => {
    const r = await runShell('sleep 30', os.tmpdir(), 500);
    expect(r).toMatch(/stopped after 0.5 s/);
  });
});
