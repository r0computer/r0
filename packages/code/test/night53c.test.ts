// NIGHT-53c: pasted text in r0 code. Bracketed paste keeps a paste in the line being typed until Enter (a paste without
// a final line break used to send all but its last line at once), control characters inside a paste do not act as
// keys, text typed without Enter while the model works is not taken as the answer to Allow?, and the terminal's paste
// mode is turned off when r0 code stops (Ctrl+Z) or ends. The pty part runs the real CLI loop; Linux and macOS with python3.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildSync } from 'esbuild';
import { PasteInput, unpaste, PASTE_NL } from '../src/paste';

const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
async function through(parts: string[], gap = 0) {
  const src = new (await import('node:stream')).PassThrough() as any;
  const pi = new PasteInput(src); src.pipe(pi);
  let got = ''; pi.on('data', (b: Buffer) => (got += b.toString()));
  for (const p of parts) { src.write(Buffer.from(p)); await wait(gap); }
  await wait(60);
  return { got, pi };
}

describe('NIGHT-53c PasteInput', () => {
  it('turns pasted line breaks into the marker and drops control characters inside a paste only', async () => {
    const { got, pi } = await through(['ab\x1b[200~x\r\ny\nz\x03\x04\x1a\x1b[A\tq\x1b[201~\x1b[D']);
    expect(got).toBe(`abx${PASTE_NL}y${PASTE_NL}z[A\tq\x1b[D`);
    expect(pi.pasted).toBe(2);
  });
  it('finds markers cut between reads, and lets a lone Esc through', async () => {
    expect((await through(['a\x1b[20', '0~b\nc\x1b[2', '01~d'], 5)).got).toBe(`ab${PASTE_NL}cd`);
    expect((await through(['\x1b'])).got).toBe('\x1b');
    expect((await through(['é'.slice(0, 1), '日本'], 5)).got).toBe('é日本');
  });
  it('tells about Ctrl+Z typed outside a paste only', async () => {
    const src = new (await import('node:stream')).PassThrough() as any, pi = new PasteInput(src); src.pipe(pi); pi.resume();
    let n = 0; pi.onSuspend = () => n++;
    src.write('\x1b[200~\x1a\x1b[201~'); await wait(10); expect(n).toBe(0);
    src.write('\x1a'); await wait(10); expect(n).toBe(1);
  });
  it('unpaste gives back the text and its line count', () => {
    const pi = { pasted: 2 } as PasteInput;
    expect(unpaste(`a${PASTE_NL}b${PASTE_NL}`, pi)).toEqual({ text: 'a\nb\n', lines: 2 });
    expect(pi.pasted).toBe(0);
    expect(unpaste(`typed ${PASTE_NL}`, { pasted: 0 } as PasteInput)).toEqual({ text: `typed ${PASTE_NL}`, lines: 1 });
  });
});

const can = process.platform !== 'win32' && (() => { try { execFileSync('python3', ['-c', 'import pty'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0code-53c-'));
const prog = path.join(dir, 'prog.mjs'), drive = path.join(dir, 'drive.py');

beforeAll(() => {
  if (!can) return;
  // a model that answers GOT[<the user's last message>]; for "run it" it first asks to run the command in argv[3] (after 1 s)
  buildSync({ stdin: { contents: `
    import { runCli } from ${JSON.stringify(path.resolve('packages/code/src/cli.ts'))};
    const client = { async complete(req) {
      const last = req.messages[req.messages.length - 1], user = req.messages.filter((m) => m.role === 'user').pop();
      if (user.content === 'run it' && last.role === 'user') { await new Promise((ok) => setTimeout(ok, 1000)); return { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: process.argv[3] ?? 'true' }) } }] }; }
      return { content: 'GOT[' + JSON.stringify(last.role === 'tool' ? 'tool:' + last.content.slice(0, 40) : user.content) + ']' };
    } };
    await runCli({ root: process.argv[2], client });
    console.log('LEFT r0 code');`, resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', outfile: prog, logLevel: 'error', external: ['esbuild'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });
  // steps: [text, seconds to read after it]; with argv "shell" r0 code runs under bash job control (Ctrl+Z, fg)
  fs.writeFileSync(drive, `
import os, pty, sys, time, select, json
steps = json.loads(sys.argv[1]); shell = sys.argv[2] == 'shell'; args = sys.argv[3:]
pid, fd = pty.fork()
if pid == 0:
    os.environ.update(TERM='xterm', PS1='$ ', NO_COLOR='1')
    if shell: os.execvp('bash', ['bash', '--norc', '--noprofile', '-i'])
    os.execvp(args[0], args)
out = b''
def rd(t):
    global out
    end = time.time() + t
    while time.time() < end:
        r,_,_ = select.select([fd],[],[],0.05)
        if r:
            try: out += os.read(fd, 65536)
            except OSError: return
rd(0.5 if shell else 1.5)
for text, t in steps:
    os.write(fd, text.encode('utf-8')); rd(t)
os.kill(pid, 9)
sys.stdout.write(out.decode('utf-8', 'replace'))
`);
});
const run = (steps: [string, number][], cmd = 'true', shell = false) => {
  const root = fs.mkdtempSync(path.join(dir, 'p-'));
  const argv = shell ? [] : [process.execPath, prog, root, cmd];
  if (shell) steps = [[`${process.execPath} ${prog} ${root} '${cmd}'\r`, 1.5], ...steps];
  return { text: execFileSync('python3', [drive, JSON.stringify(steps), shell ? 'shell' : 'direct', ...argv], { timeout: 30_000 }).toString(), root };
};

describe.skipIf(!can)('NIGHT-53c pasting into r0 code in a terminal', () => {
  it('a bracketed paste without a final line break waits for Enter and is one message', () => {
    const { text } = run([['\x1b[200~line one\nline two\nline three\x1b[201~', 0.6], [' more\r', 1]]);
    expect(text).toContain('\x1b[?2004h');
    expect(text).not.toContain('GOT["line one\\nline two"]');
    expect(text).toContain('(3 lines pasted: sent as one message)');
    expect(text).toContain('GOT["line one\\nline two\\nline three more"]');
  }, 30_000);
  it('control characters in a paste do not stop or close r0 code; a pasted log starting with a path is a message', () => {
    const { text } = run([['\x1b[200~/home/me/app.py:3: error\x03\x04\x1a\nTypeError: x\x1b[201~\r', 1], ['/quit\r', 0.8]]);
    expect(text).toContain('GOT["/home/me/app.py:3: error\\nTypeError: x"]');
    expect(text).not.toContain('Unknown command');
    expect(text).toContain('LEFT r0 code');
    expect(text.lastIndexOf('\x1b[?2004l')).toBeGreaterThan(text.lastIndexOf('\x1b[?2004h'));
  }, 30_000);
  it('without bracketed paste, the last line of a paste waits for its Enter', () => {
    const { text } = run([['l1\nl2\nl3', 0.6], ['X\r', 1]]);
    expect(text).not.toContain('GOT["l1\\nl2"]');
    expect(text).toContain('GOT["l1\\nl2\\nl3X"]');
  }, 30_000);
  it('a y typed without Enter while the model works is not the answer to Allow?', () => {
    const { text, root } = run([['run it\r', 0.3], ['y', 1.5], ['\r', 1]], 'touch ran');
    expect(text).toContain('1 line typed while r0 code was working was not used as the answer');
    expect(fs.existsSync(path.join(root, 'ran'))).toBe(false);
  }, 30_000);
  it('Ctrl+Z turns paste mode off for the shell, fg turns it on again', () => {
    const { text } = run([['\x1a', 1], ['fg\r', 1.2], ['\x1b[200~a\nb\x1b[201~\r', 1]], 'true', true);
    // bash writes these codes around its own prompt too, so only what r0 code wrote counts: after its start up to the
    // stop, and after fg (bash turns the mode off before it runs fg) up to the next answer
    const z = text.indexOf('Stopped'), up = text.slice(text.indexOf('prog.mjs'), z);
    expect(z).toBeGreaterThan(0);
    expect(up.lastIndexOf('\x1b[?2004h')).toBeGreaterThan(-1);
    expect(up.lastIndexOf('\x1b[?2004l')).toBeGreaterThan(up.lastIndexOf('\x1b[?2004h'));
    const back = text.slice(text.lastIndexOf('fg'), text.indexOf('GOT['));
    expect(back.lastIndexOf('\x1b[?2004h')).toBeGreaterThan(back.lastIndexOf('\x1b[?2004l'));
    expect(text).toContain('GOT["a\\nb"]');
  }, 30_000);
});
