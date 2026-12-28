// NIGHT-3af: a command that would show secrets to the model (cat .env, env, echo $GITHUB_TOKEN) is asked with a plain
// warning above it, also with autoApprove; ordinary commands are asked as before.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, secretCommandNote, type Ask } from '../src/tools.ts';

const dir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3af-')); fs.writeFileSync(path.join(d, '.env'), 'API_KEY=sk-test\n'); return d; };
const record = (seen: string[], yes = true): Ask => async (q) => { seen.push(q.detail); return yes; };

describe('NIGHT-3af: secretCommandNote', () => {
  it('names secret files, whatever reads them', () => {
    expect(secretCommandNote('cat .env')).toBe("Careful: this command names .env, a file that usually holds secrets (keys, passwords). Whatever it prints goes to the model. Allow it only if you asked for this.\n");
    for (const c of ['cat ./.env.local', 'head -5 config/prod.env', 'grep KEY .env', 'git show HEAD:.env', 'Get-Content .env', 'python -c "print(open(\'.env\').read())"', 'cat ~/.aws/credentials', 'type C:\\Users\\a\\.ssh\\id_rsa', 'cat secrets/db.txt'])
      expect(secretCommandNote(c), c).toMatch(/^Careful: this command names \S+, a file that usually holds secrets/);
    expect(secretCommandNote('cat .env .npmrc')).toMatch(/names \.env and \.npmrc, files that usually hold secrets/);
  });
  it('whole environment and secret-looking variables', () => {
    for (const c of ['env', 'printenv', 'env | sort', 'export -p', 'set', 'node -e "console.log(process.env)"', 'python -c "import os; print(os.environ)"', 'gci env:'])
      expect(secretCommandNote(c), c).toMatch(/prints your environment variables, which often hold tokens and keys/);
    expect(secretCommandNote('echo $GITHUB_TOKEN')).toMatch(/prints \$GITHUB_TOKEN, a name that looks like a secret/);
    expect(secretCommandNote('printenv OPENAI_API_KEY')).toMatch(/prints OPENAI_API_KEY, a name/);
    expect(secretCommandNote('echo %DB_PASSWORD%')).toMatch(/prints %DB_PASSWORD%/);
    expect(secretCommandNote('cat .env; env')).toMatch(/names \.env, .*; it also prints your environment variables/);
  });
  it('ordinary commands stay quiet', () => {
    for (const c of ['npm test', 'cp .env.example .env.local.example', 'cat .env.example', 'gh secret list', 'kubectl get secrets', 'env NODE_ENV=test npm test', 'FOO=1 npm run build', 'echo $HOME $PATH', 'node -e "console.log(process.env.NODE_ENV)"', 'python -c "print(os.environ.get(\'HOME\'))"', 'printenv HOME', 'set -e; npm test', 'curl -H "Authorization: Bearer $TOKEN" https://example.com', 'git log --oneline', 'ls src/env.ts', 'cat src/secretsView.tsx', 'export NODE_ENV=test'])
      expect(secretCommandNote(c), c).toBe('');
  });
  it('a bare word counts only when that file is in the project', () => {
    expect(secretCommandNote('cat secrets', () => false)).toBe('');
    expect(secretCommandNote('cat secrets', (w) => w === 'secrets')).toMatch(/names secrets,/);
  });
});

describe('NIGHT-3af: the run question', () => {
  it('cat .env: warned above the command; a no runs nothing', async () => {
    const d = dir(), seen: string[] = [];
    const r = await new Workspace(d, record(seen, false)).run('cat .env > copied.txt');
    expect(seen[0]).toMatch(/^Careful: this command names \.env, .*\ncat \.env > copied\.txt\n\(in /);
    expect(r).toMatch(/did not allow/);
    expect(fs.existsSync(path.join(d, 'copied.txt'))).toBe(false);
  });
  it('asked even with autoApprove; ordinary commands are not', async () => {
    const d = dir(), seen: string[] = [];
    const ws = new Workspace(d, record(seen, false), { autoApprove: true });
    expect(await ws.run('cat .env')).toMatch(/did not allow/);
    expect(await ws.run('echo hi')).toMatch(/hi/);
    expect(seen).toHaveLength(1);
  });
  it('ordinary commands are asked as before', async () => {
    const d = dir(), seen: string[] = [];
    await new Workspace(d, record(seen)).run('echo ok');
    expect(seen[0]).toMatch(/^echo ok\n\(in /);
  });
});
