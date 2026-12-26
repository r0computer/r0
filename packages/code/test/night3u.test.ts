// NIGHT-3u: a dev server or a watch mode that waits for the user is stopped after its output goes quiet.
import { describe, it, expect, afterEach } from 'vitest';
import os from 'node:os';
import { runShell, setWaitingQuiet, WAITING_LINE } from '../src/tools.ts';

const node = (js: string) => `node -e ${JSON.stringify(js)}`;
afterEach(() => setWaitingQuiet(10_000));
const posix = process.platform !== 'win32'; // stopping a shell's children needs a process group (as in NIGHT-3j)

describe('NIGHT-3u: commands that wait for the user', () => {
  it.runIf(posix)('a dev server that printed its address is stopped once quiet, and the model is told why', async () => {
    setWaitingQuiet(400);
    const t0 = Date.now();
    const r = await runShell(node(`console.log('  \\x1b[32m➜\\x1b[0m  Local:   http://localhost:5173/'); setInterval(() => {}, 1000)`), os.tmpdir(), 20_000);
    expect(Date.now() - t0).toBeLessThan(8000);
    expect(r).toContain('Local:   http://localhost:5173/');
    expect(r).toMatch(/it printed "Local:\s+http:\/\/" and then nothing for 0\.4 s: a server or a watch mode, which does not end by itself, so r0 code stopped it\. Run tests once \(vitest run/);
  });
  it('a watch mode that keeps printing is not stopped while it prints', async () => {
    setWaitingQuiet(400);
    const r = await runShell(node(`console.log('Watching for file changes.'); let n = 0; const i = setInterval(() => { console.log('tick ' + n); if (++n === 8) { clearInterval(i); } }, 150)`), os.tmpdir(), 20_000);
    expect(r).toMatch(/^exit code 0/); expect(r).toContain('tick 7'); expect(r).not.toMatch(/r0 code stopped it/);
  });
  it('a test run that starts a server and goes on quietly is left alone', async () => {
    setWaitingQuiet(300);
    const r = await runShell(node(`console.log('server listening on port 3000'); setTimeout(() => console.log('12 passed'), 900)`), os.tmpdir(), 20_000);
    expect(r).toMatch(/^exit code 0[\s\S]*12 passed/); expect(r).not.toMatch(/stopped/);
  });
  it('knows the usual waiting lines and not ordinary ones', () => {
    for (const l of [' Waiting for file changes...', '[12:00:01] Watching for file changes.', 'Watch Usage', ' press h + enter to show help', '  VITE v6.0.0  ready in 312 ms', 'INFO:     Uvicorn running on http://127.0.0.1:8000 (Press CTRL+C to quit)', ' * Running on http://127.0.0.1:5000', 'Starting development server at http://127.0.0.1:8000/', 'Serving HTTP on 0.0.0.0 port 8000 (http://0.0.0.0:8000/) ...', 'Hit CTRL-C to stop the server', '  - Local:        http://localhost:3000'])
      expect(l, l).toMatch(WAITING_LINE);
    for (const l of ['server listening on 3000', '✓ Compiled successfully', 'webpack compiled', 'All files ready', 'Tests 12 passed', 'local: false'])
      expect(l, l).not.toMatch(WAITING_LINE);
  });
});
