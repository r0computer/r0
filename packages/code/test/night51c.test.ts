// NIGHT-51c: r0 code when the user leaves the terminal. Ctrl+Z then fg goes on where it was (it used to end at once and
// lose the conversation); a closed terminal (SIGHUP) or a kill (SIGTERM) stops the command it was running (which used to
// go on unseen past its time limit). Runs the real CLI loop as its own program, in a pseudo-terminal with a shell for
// Ctrl+Z; Linux and macOS with python3 only.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { buildSync } from 'esbuild';

const can = process.platform !== 'win32' && (() => { try { execFileSync('python3', ['-c', 'import pty'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0code-51c-'));
const prog = path.join(dir, 'prog.mjs');
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
async function until(f: () => boolean, ms = 10_000) { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('timed out'); await wait(50); } }
const alive = (mark: string) => { try { return execFileSync('ps', ['-eo', 'args']).toString().split('\n').some((l) => l.includes(mark) && !l.includes('ps -eo')); } catch { return false; } };

beforeAll(() => {
  if (!can) return;
  // the CLI with a model that asks once to run the command given in argv[3], then answers "Done."
  buildSync({ stdin: { contents: `
    import { runCli } from ${JSON.stringify(path.resolve('packages/code/src/cli.ts'))};
    const cmd = process.argv[3]; let n = 0;
    const client = { async complete() { n++; return n === 1 ? { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: cmd }) } }] } : { content: 'Done.' }; } };
    await runCli({ root: process.argv[2], client });
    console.log('LEFT r0 code');`, resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', outfile: prog, logLevel: 'error', external: ['esbuild'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });
});

describe.skipIf(!can)('NIGHT-51c r0 code when the terminal goes away', () => {
  for (const sig of ['SIGHUP', 'SIGTERM'] as const) {
    it(`${sig} while a command runs stops the command too`, async () => {
      const root = fs.mkdtempSync(path.join(dir, 'p-')), mark = path.join(root, 'left');
      const c = spawn(process.execPath, [prog, root, `echo on > ${root}/on; sleep 30; touch ${mark}`], { stdio: ['pipe', 'pipe', 'pipe'] });
      let text = ''; c.stdout.on('data', (b) => (text += b));
      c.stdin.write('run it\n');
      await until(() => text.includes('Allow?'));
      c.stdin.write('y\n');
      await until(() => fs.existsSync(path.join(root, 'on')));
      expect(alive(mark)).toBe(true);
      const code = await new Promise<number | null>((ok) => { c.on('exit', (x) => ok(x)); c.kill(sig); });
      expect(code).toBe(sig === 'SIGHUP' ? 129 : 143);
      await until(() => !alive(mark), 3000);
      if (sig === 'SIGTERM') expect(text).toContain('r0 code was ended (SIGTERM); the command it was running was stopped too.');
    }, 20_000);
  }

  it('Ctrl+Z and fg go on at the open question and at the prompt, with what was typed', async () => {
    const root = fs.mkdtempSync(path.join(dir, 'p-')), done = path.join(root, 'ran');
    const py = `
import os, pty, sys, time, select, re
pid, fd = pty.fork()
if pid == 0:
    os.environ.update(TERM='xterm', PS1='$ ', NO_COLOR='1')
    os.execvp('bash', ['bash', '--norc', '--noprofile', '-i'])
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
send(${JSON.stringify(`${process.execPath} ${prog} ${root} 'touch ${done}'\n`)}, 'r0> ')
send('run', 'run'); send('\\x1a', 'Stopped'); send('fg\\n', 'r0> run')
send(' it\\n', 'Allow?'); send('\\x1a', 'Stopped'); send('fg\\n', 'Allow?')
send('y\\n', 'Done.'); send('/quit\\n', 'LEFT r0 code'); os.write(fd, b'exit\\n'); rd(0.5)
sys.stdout.write(plain().decode('utf8', 'replace'))`;
    const text = execFileSync('python3', ['-c', py], { timeout: 60_000 }).toString();
    if (process.env.R0_SHOW) console.log(text);
    expect(text).not.toMatch(/unsettled top-level await/);
    expect(text).toContain('r0> run'); // the half-typed message came back after fg
    expect(fs.existsSync(done)).toBe(true); // the yes after the second fg was the answer to the open question
    expect(text).toContain('Done.');
  }, 70_000);
});
