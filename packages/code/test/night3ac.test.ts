// NIGHT-3ac: commands that ask a question get no keyboard; the model is told the command most likely did nothing.
import { describe, it, expect, afterEach } from 'vitest';
import os from 'node:os';
import { runShell, setWaitingQuiet, askedQuestion, stripTerminal } from '../src/tools.ts';

const node = (js: string) => `node -e ${JSON.stringify(js)}`;
// printed text goes through base64, so cmd.exe on Windows never sees non-ASCII characters on its command line
const print = (t: string, after = '') => node(`process.stdout.write(Buffer.from('${Buffer.from(t).toString('base64')}', 'base64'));${after}`);
afterEach(() => setWaitingQuiet(10_000));
const posix = process.platform !== 'win32';
// what the tools printed on 2026-12-27 with no keyboard (create-next-app 16.5.3, shadcn 4.24.1, create-astro, npm 11 init, degit 3.10.1)
const NEXT = '\x1b[?25l\x1b[36m?\x1b[39m \x1b[1mWould you like to use the recommended Next.js defaults?\x1b[22m \x1b[90m›\x1b[39m \x1b[90m- Use arrow-keys. Return to submit.\x1b[39m\n\x1b[36m❯\x1b[39m   \x1b[36m\x1b[4mYes, use recommended defaults\x1b[39m\x1b[24m\x1b[90m - TypeScript, ESLint\x1b[39m\n    No, customize settings\x1b[90m\x1b[39m\n';
const SHADCN = '\x1b[?25l\x1b[36m?\x1b[39m \x1b[1mSelect a template\x1b[22m \x1b[90m›\x1b[39m \x1b[90m- Use arrow-keys. Return to submit.\x1b[39m\n\x1b[36m❯\x1b[39m   Next.js\n    Vite\n    TanStack Start\n    React Router\n    Astro\n    Laravel\n';
const ASTRO = '\x1b[2K\x1b[1G\n   dir   Where should we create your new project?\n         ./interstellar-iron\x1b7\x1b8';
const NPMINIT = 'This utility will walk you through creating a package.json file.\n\nPress ^C at any time to quit.\npackage name: (w3) ';
const DEGIT = '\x1b[?25l\x1b[?25h\x1b[36m?\x1b[39m \x1b[1mRepo to clone?\x1b[22m \x1b[2m…\x1b[22m \n\x1b[35mNo matching choices\x1b[39m\x1b[1A\x1b[20G\x1b[?25h\n';
const T3 = '\nAborting installation...\nSystemError [ERR_TTY_INIT_FAILED]: TTY initialization failed: uv_tty_init returned EINVAL (invalid argument)\n';

describe('NIGHT-3ac: commands that ask a question', () => {
  it('finds the question in what real scaffolding tools printed', () => {
    expect(askedQuestion(NEXT)).toBe('? Would you like to use the recommended Next.js defaults? › - Use arrow-keys. Return to submit.');
    expect(askedQuestion(SHADCN)).toMatch(/^\? Select a template ›/);
    expect(askedQuestion(ASTRO, true, true)).toBe('dir   Where should we create your new project?');
    expect(askedQuestion(NPMINIT, true, true)).toBe('package name: (w3)');
    expect(askedQuestion(DEGIT)).toBe('? Repo to clone? …');
    expect(askedQuestion(T3, true)).toMatch(/ERR_TTY_INIT_FAILED/);
    expect(askedQuestion('Do you want to continue? [Y/n] Abort.')).toBe('Do you want to continue? [Y/n] Abort.');
    expect(askedQuestion('Overwrite file? (y/N) ')).toBe('Overwrite file? (y/N)');
  });
  it('leaves ordinary output alone', () => {
    for (const t of ['Tests 12 passed\n', '?? new-file.ts\n M src/a.ts\n', 'FAQ\n\nWhy r0?', 'config:\n  key:', 'Installing dependencies…', 'error TS2322: Type string is not assignable\n', 'What is this? A note.\n'])
      expect(askedQuestion(t), JSON.stringify(t)).toBeUndefined();
    // the loose end-of-output rule only when asked for (non-zero exit or terminal codes)
    expect(askedQuestion('FAQ\n\nWhy r0?', true, true)).toBe('Why r0?');
    // "no terminal" lines count only when the command failed, and only at its end
    expect(askedQuestion(T3)).toBeUndefined();
    expect(askedQuestion('warning: stdin is not a tty\nstep 1\nstep 2\nstep 3\nerror: build failed\n', true)).toBeUndefined();
    expect(askedQuestion('? Project name: › my-app')).toBe('? Project name: › my-app');
  });
  it('removes cursor save/restore and character set codes', () => {
    expect(stripTerminal('./app\x1b7\x1b8')).toBe('./app');
    expect(stripTerminal('done\x1b(B\x1b[m')).toBe('done');
  });
  it('a command that ends with exit code 0 at a menu gets a note that it most likely did nothing', async () => {
    const r = await runShell(print(SHADCN), os.tmpdir(), 20_000);
    expect(r).toMatch(/^exit code 0/);
    expect(r).toContain('(the command asked "? Select a template › - Use arrow-keys. Return to submit." and could not get an answer: commands here have no keyboard. Whatever its exit code says, it most likely stopped there and did nothing (check before going on). Run it again with the options that answer its questions, often --yes or -y; its --help lists them)');
  });
  it('npm init style: stopped at a field with exit code 1', async () => {
    const r = await runShell(print(NPMINIT, ' process.exitCode = 1'), os.tmpdir(), 20_000);
    expect(r).toMatch(/^exit code 1[\s\S]*\(the command asked "package name: \(w3\)" and could not get an answer/);
  });
  it('a file that ends in a question, printed with exit code 0, gets no note', async () => {
    const r = await runShell(print('# FAQ\n\nWhy r0?'), os.tmpdir(), 20_000);
    expect(r).toBe('exit code 0\n# FAQ\n\nWhy r0?');
  });
  it.runIf(posix)('a question that waits instead of ending is stopped once quiet, with the same note', async () => {
    setWaitingQuiet(400);
    const t0 = Date.now();
    const r = await runShell(print('? Project name? › my-app', ' setInterval(() => {}, 1000)'), os.tmpdir(), 20_000);
    expect(Date.now() - t0).toBeLessThan(8000);
    expect(r).toContain('(the command asked "? Project name? › my-app" and could not get an answer');
    expect(r.match(/could not get an answer/g)).toHaveLength(1);
  });
  it('a quiet step after a no-terminal warning is not stopped', async () => {
    setWaitingQuiet(300);
    const r = await runShell(node(`console.log('warning: stdin is not a tty'); setTimeout(() => console.log('built'), 900)`), os.tmpdir(), 20_000);
    expect(r).toMatch(/^exit code 0[\s\S]*built/); expect(r).not.toMatch(/stopped|could not get an answer/);
  });
});
