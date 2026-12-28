// NIGHT-3ae: started in the home folder (or /, /home, /Users), r0 code says it is not a project and asks before anything
// is read or sent; shell histories and CLI login folders count as secret files.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { runCli } from '../src/cli.ts';
import { broadFolder, SECRETISH } from '../src/tools.ts';
import type { ModelClient } from '../src/agent.ts';

const client = (seen: unknown[]): ModelClient => ({ complete: async (r: unknown) => { seen.push(r); return { content: 'ok', verification: { state: 'verified', provider: 'tinfoil' }, credits: 1 } as any; } } as any);

describe('NIGHT-3ae: a folder that is not a project', () => {
  it('broadFolder: home, the folder of home folders and the top of the disk; a project is not', () => {
    const h = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3ae-'));
    fs.mkdirSync(path.join(h, 'proj'));
    expect(broadFolder(h, h)).toBe('home');
    expect(broadFolder(path.dirname(fs.realpathSync(h)), h)).toBe('top');
    expect(broadFolder(path.parse(h).root, h)).toBe('top');
    expect(broadFolder(path.join(h, 'proj'), h)).toBeUndefined();
    expect(broadFolder(path.join(h, 'proj'), '')).toBeUndefined();
  });
  for (const [answer, sent] of [['n', false], ['y', true]] as const) {
    it(`in the home folder: asks first; ${answer} ${sent ? 'goes on' : 'reads and sends nothing'}`, async () => {
      const h = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3ae-')), old = process.env.HOME, oldW = process.env.USERPROFILE;
      process.env.HOME = h; process.env.USERPROFILE = h; // os.homedir() reads USERPROFILE on Windows
      try {
        const seen: unknown[] = [], input = new PassThrough(), output = new PassThrough(); let text = '';
        output.on('data', (b) => (text += b));
        const run = runCli({ root: h, client: client(seen), input, output });
        input.write(`${answer}\n`);
        input.write('hello\n');
        await new Promise((ok) => setTimeout(ok, 150));
        input.write('/quit\n');
        await run;
        expect(text).toContain("This is your home folder, not a project. r0 code may read any file in it");
        expect(text).toContain('Better: answer n, cd into a project folder and start again there, or name one: npx @r0computer/code ./my-project');
        expect(text).toContain('Go on in this folder anyway? [y/N]');
        if (sent) expect(seen.length).toBe(1); else { expect(seen.length).toBe(0); expect(text).toContain('Nothing was read or sent.'); }
      } finally { process.env.HOME = old; if (oldW === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = oldW; }
    });
  }
  it('a project folder starts without the question', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3ae-')), input = new PassThrough(), output = new PassThrough(); let text = '';
    output.on('data', (b) => (text += b));
    const run = runCli({ root: d, client: client([]), input, output });
    input.write('/quit\n');
    await run;
    expect(text).not.toContain('not a project');
  });
  it('shell histories, gh/gcloud/azure logins, pass and wallet keystores are secret files; look-alikes are not', () => {
    for (const f of ['.bash_history', '.zsh_history', '.python_history', '.node_repl_history', '.psql_history', 'sub/.mysql_history',
      '.config/gh/hosts.yml', '.config/gcloud/credentials.db', '.azure/msal_token_cache.json', '.password-store/x.gpg',
      '.ethereum/keystore/UTC--a', '.foundry/keystores/dev', '.ssh/config']) expect(SECRETISH.test(f), f).toBe(true);
    for (const f of ['src/history.ts', 'history.md', 'docs/.config/app.json', 'src/a.ts', '.config/nvim/init.lua', 'README.md']) expect(SECRETISH.test(f), f).toBe(false);
  });
});
