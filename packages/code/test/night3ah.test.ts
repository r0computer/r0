// NIGHT-3ah: a command whose loss /undo cannot bring back (deleting files, throwing away work git has not committed,
// force-pushing, > onto a file) is asked with a plain warning above it, also with autoApprove; ordinary commands are
// asked as before.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Workspace, lossNote, gitUncommitted, type Ask } from '../src/tools.ts';

const files = new Set(['README.md', 'src/app.ts', 'notes.txt']);
const ex = (p: string) => files.has(p);

describe('NIGHT-3ah: lossNote', () => {
  it('deleting files', () => {
    for (const c of ['rm -rf dist', 'rm src/app.ts', 'sudo rm -r build', 'cd web && rm -rf node_modules', 'del /s /q build', 'rd /s /q build', 'Remove-Item -Recurse -Force dist', 'find . -name "*.log" -delete', 'find . -name "*.tmp" -exec rm {} +', 'git ls-files -z | xargs -0 rm', 'unlink old.txt'])
      expect(lossNote(c, ex), c).toMatch(/^Careful: this command deletes files \(.+\)\. \/undo cannot bring them back\.\nAllow it only if you asked for this\.\n$/);
    expect(lossNote('rm -rf dist')).toContain('(rm -rf dist)');
  });
  it('git work that is not committed', () => {
    for (const c of ['git reset --hard', 'git reset --hard HEAD~1', 'git checkout -- .', 'git checkout .', 'git checkout src/app.ts', 'git -C web checkout -f main', 'git restore .', 'git restore --worktree --staged src/app.ts', 'git stash drop', 'git stash clear', 'git branch -D feature'])
      expect(lossNote(c, ex), c).toMatch(/^Careful: this command throws away changes not committed to git \(.+\)\. Neither git nor \/undo can bring them back\./);
    expect(lossNote('git clean -fdx', ex)).toMatch(/throws away files git does not track \(git clean -fdx\)/);
    const n = lossNote('git reset --hard', ex, () => ['src/a.ts', 'src/b.ts', 'c', 'd', 'e', 'f', 'g']);
    expect(n).toContain('git shows 7 files with work not committed: src/a.ts, src/b.ts, c, d, e (and 2 more).');
    expect(lossNote('git reset --hard', ex, () => { throw new Error('no git'); })).toMatch(/bring them back\.\nAllow/);
  });
  it('force push and replacing a file', () => {
    for (const c of ['git push --force', 'git push -f origin main', 'git push --force-with-lease', 'git push origin +main', 'git push origin --delete old', 'git push origin :old'])
      expect(lossNote(c, ex), c).toMatch(/^Careful: this command overwrites or deletes history on the remote/);
    expect(lossNote('echo "# App" > README.md', ex)).toMatch(/^Careful: this command replaces what README\.md holds now\. \/undo cannot bring it back\./);
    expect(lossNote('cat a b &> notes.txt', ex)).toMatch(/replaces what notes\.txt holds now/);
  });
  it('several at once, one line each', () => {
    const n = lossNote('rm -rf dist && git reset --hard && git push -f', ex);
    expect(n.split('\n').filter((l) => l.startsWith('Careful:'))).toHaveLength(3);
  });
  it('ordinary commands stay quiet', () => {
    for (const c of ['npm test', 'npm run build', 'git status', 'git diff', 'git log --oneline', 'git checkout main', 'git checkout -b feature', 'git switch -c x', 'git restore --staged src/app.ts', 'git reset HEAD src/app.ts', 'git reset --soft HEAD~1', 'git clean -n', 'git clean -fdn', 'git stash', 'git stash pop', 'git branch -d merged', 'git push', 'git push origin main', 'git commit -m "rm -rf is gone"', 'echo hi >> notes.txt', 'npm test 2>&1', 'npm test > out.log', 'node build.js 2>/dev/null', 'ls > /dev/null', 'find . -name "*.ts"', 'cat README.md', 'grep -r rm src', 'npm rm left-pad', 'pip install -r requirements.txt', 'cargo test --release'])
      expect(lossNote(c, ex), c).toBe('');
  });
});

describe('NIGHT-3ah: the question', () => {
  const repo = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3ah-'));
    const git = (...a: string[]) => execFileSync('git', a, { cwd: d, stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
    git('init', '-q'); fs.writeFileSync(path.join(d, 'a.txt'), '1\n'); git('add', '.'); git('commit', '-qm', 'one');
    fs.writeFileSync(path.join(d, 'a.txt'), 'a day of work\n'); fs.writeFileSync(path.join(d, 'new.txt'), 'x\n');
    return d;
  };
  it('names the files git shows as not committed', () => {
    const d = repo();
    expect(gitUncommitted(d).sort()).toEqual(['a.txt', 'new.txt']);
    expect(gitUncommitted(fs.mkdtempSync(path.join(os.tmpdir(), 'r0n3ah-')))).toEqual([]);
  });
  it('is asked even with autoApprove, and a no keeps the work', async () => {
    const d = repo(); const seen: string[] = [];
    const ask: Ask = async (q) => { seen.push(q.detail); return false; };
    const ws = new Workspace(d, ask, { autoApprove: true });
    expect(await ws.run('git reset --hard')).toMatch(/did not allow/);
    expect(seen[0]).toMatch(/^Careful: this command throws away changes not committed to git \(git reset --hard\)\. Neither git nor \/undo can bring them back\. git shows 2 files with work not committed: a\.txt, new\.txt\.\nAllow it only if you asked for this\.\ngit reset --hard\n/);
    expect(fs.readFileSync(path.join(d, 'a.txt'), 'utf8')).toBe('a day of work\n');
    expect(await ws.run('echo replaced > a.txt')).toMatch(/did not allow/);
    expect(seen[1]).toMatch(/replaces what a\.txt holds now/);
    // ordinary commands still run without a question under autoApprove
    expect(await ws.run('git status --porcelain')).toMatch(/a\.txt/);
    expect(seen).toHaveLength(2);
  });
});
