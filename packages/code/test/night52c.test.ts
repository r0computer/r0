// NIGHT-52c: r0 code for a user who needs contrast in the terminal. Faint text (SGR 2) is drawn at about half strength
// (about 3.7:1 on the usual dark and light themes) and no palette setting brings it back, yet the lines that say what
// was run, read or changed, why an answer stopped and that a refusal went to the model were faint. The question's title
// was bold yellow, which many terminals (macOS Terminal, iTerm2, xterm) draw as bright yellow: about 1.3:1 on a light
// background. And a coloured word inside a faint line (the enclave state in the status line) ended the faint for the
// rest of the line. Runs the real CLI loop in a pseudo-terminal (colours on) and reads the bytes; Linux and macOS with
// python3 only.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildSync } from 'esbuild';
import { paint } from '../src/cli.ts';

describe('NIGHT-52c a coloured word inside a faint line', () => {
  it('opens the outer style again after the inner reset', () => {
    const col = paint(true);
    expect(col(2, `a ${col(32, 'ok')} b`)).toBe('\x1b[2ma \x1b[32mok\x1b[0m\x1b[2m b\x1b[0m');
    expect(paint(false)(2, 'a')).toBe('a');
  });
});

const can = process.platform !== 'win32' && (() => { try { execFileSync('python3', ['-c', 'import pty'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0code-52c-'));
const prog = path.join(dir, 'prog.mjs');

beforeAll(() => {
  if (!can) return;
  // a model that asks twice to run "echo hi" (the first is refused with a reason), then answers "Done."
  buildSync({ stdin: { contents: `
    import { runCli } from ${JSON.stringify(path.resolve('packages/code/src/cli.ts'))};
    let n = 0;
    const ask = (id) => ({ content: null, tool_calls: [{ id, type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: 'echo hi' }) } }] });
    const client = { async complete() { n++; return n <= 2 ? ask('c' + n) : { content: 'Done.' }; } };
    await runCli({ root: process.argv[2], client });
    console.log('LEFT r0 code');`, resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', outfile: prog, logLevel: 'error', external: ['esbuild'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });
});

describe.skipIf(!can)('NIGHT-52c what r0 code reports is not faint', () => {
  it('tool lines, the refusal note and the question title are in full contrast; the status line stays faint to its end', () => {
    const root = fs.mkdtempSync(path.join(dir, 'p-'));
    const py = `
import os, pty, sys, time, select, re
pid, fd = pty.fork()
if pid == 0:
    env = {k: v for k, v in os.environ.items() if k not in ('NO_COLOR', 'FORCE_COLOR')}
    env['TERM'] = 'xterm-256color'
    os.execve(${JSON.stringify(process.execPath)}, [${JSON.stringify(process.execPath)}, ${JSON.stringify(prog)}, ${JSON.stringify(root)}], env)
out = b''
def rd(t):
    global out
    end = time.time() + t
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.05)
        if r:
            try: out += os.read(fd, 65536)
            except OSError: return
def plain(): return re.sub(rb'\\x1b\\[[0-9;?]*[A-Za-z]|\\r', b'', out)
def until(s, t=15, more=0):
    end = time.time() + t
    while plain().count(s.encode()) <= more and time.time() < end: rd(0.1)
def send(s, then): n = plain().count(then.encode()); os.write(fd, s.encode()); until(then, more=n)
until('r0> ')
send('say hi\\n', 'Allow?'); send('no, just say hello\\n', 'Allow?'); send('y\\n', 'Done.'); rd(0.5)
send('/quit\\n', 'LEFT r0 code'); rd(0.3)
sys.stdout.write(out.decode('utf8', 'replace'))`;
    const raw = execFileSync('python3', ['-c', py], { timeout: 60_000 }).toString();
    if (process.env.R0_SHOW) fs.writeFileSync(process.env.R0_SHOW, raw);
    const lines = raw.split(/\r?\n/);
    const line = (re: RegExp) => { const l = lines.find((x) => re.test(x.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''))); expect(l, String(re)).toBeDefined(); return l!; };
    expect(raw).toContain('\x1b['); // colours are on in this terminal
    const tool = line(/^· run_command /);
    expect(tool).not.toContain('\x1b[2m');
    expect(line(/^Not allowed\. Your words go to the model/)).not.toContain('\x1b[2m');
    const titles = lines.filter((x) => x.includes('Run this command?'));
    expect(titles).toHaveLength(2);
    for (const t of titles) expect(t).toBe('\x1b[1mRun this command?\x1b[0m'); // bold in the terminal's own colour, not yellow
    const status = line(/ request(s)? · .* mode$/);
    expect(status.startsWith('\x1b[2m')).toBe(true);
    // every reset inside the faint status line is followed by the faint again
    expect(status.slice(0, -4).split('\x1b[0m').slice(1).every((p) => p.startsWith('\x1b[2m'))).toBe(true);
  }, 70_000);
});
