// r0 code: the tools the model may call. Everything stays inside the folder the user chose (the root); paths that leave
// it, through ".." or a symbolic link, are refused. Reading is free, except files that usually hold secrets (.env, keys),
// which need a yes. Every file change and every command needs a yes by default, and is shown first: a change as a
// diff, a command as the exact text. Changes are remembered so /undo can put the files back.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import os from 'node:os';

/** The folder as ~/... when it is inside the home folder (shorter, and no user name on screen). */
export function homeShort(p: string, home = os.homedir()): string {
  return home && (p === home || p.startsWith(home + path.sep)) ? '~' + p.slice(home.length) : p;
}
import { diffLines } from './diff.ts';

export interface Ask { (q: { kind: 'write' | 'command' | 'secret' | 'mcp'; title: string; detail: string }): Promise<boolean> }
export interface ToolDef { name: string; description: string; parameters: Record<string, unknown>; readOnly: boolean }

const MAX_READ = 200_000, MAX_OUT = 30_000, MAX_LIST = 400;
const SKIP = new Set(['.git', 'node_modules', 'dist', 'build', '.next', 'target', '__pycache__', '.venv', 'venv']);
/** Files that usually hold secrets: read only after a yes. */
export const SECRETISH = /(^|[\\/])(\.env(\..*)?|.*\.env|.*\.(pem|key|p12|pfx|keystore|jks)|id_(rsa|ed25519|ecdsa|dsa)(\.pub)?|\.npmrc|\.pypirc|\.netrc|credentials(\.json)?|\.git-credentials|\.pgpass|\.htpasswd|\.dockercfg|.*\.tfstate(\.backup)?|.*\.tfvars|\.?secrets?(\.[a-z]+)?|.*\.secrets?)$|(^|[\\/])\.?secrets?[\\/]/i; // both separators (Windows)

export const TOOLS: ToolDef[] = [
  { name: 'list_files', readOnly: true, description: 'List files and folders under a folder of the project (relative path, default "."). Skips .git, node_modules and build output.', parameters: { type: 'object', properties: { path: { type: 'string' }, depth: { type: 'integer', minimum: 1, maximum: 6 } } } },
  { name: 'read_file', readOnly: true, description: 'Read a text file of the project. Optional 1-based line range.', parameters: { type: 'object', properties: { path: { type: 'string' }, start_line: { type: 'integer' }, end_line: { type: 'integer' } }, required: ['path'] } },
  { name: 'search', readOnly: true, description: 'Search the project files for a plain text (not a regular expression). Returns path:line: text, at most 100 hits.', parameters: { type: 'object', properties: { text: { type: 'string' }, path: { type: 'string' } }, required: ['text'] } },
  { name: 'write_file', readOnly: false, description: 'Create or replace a whole file. The user sees the diff and must agree.', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'edit_file', readOnly: false, description: 'Replace one exact piece of text in a file with another. old_text must appear exactly once. The user sees the diff and must agree.', parameters: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['path', 'old_text', 'new_text'] } },
  { name: 'run_command', readOnly: false, description: 'Run a shell command in the project folder (for example tests or a build). The user sees the exact command and must agree. 120 s limit.', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
];

export class Workspace {
  readonly root: string;
  /** Undo stack: each entry is the files one change touched, with their content before (null: did not exist). */
  readonly history: { what: string; files: { file: string; before: string | null }[] }[] = [];
  constructor(root: string, readonly ask: Ask, readonly opts: { autoApprove?: boolean; timeoutMs?: number } = {}) { this.root = fs.realpathSync(root); }

  /** The absolute path inside the root, or an error. Follows symbolic links of existing parts. */
  resolve(p: unknown): string {
    if (p === undefined || p === null || (typeof p === 'string' && !p.trim())) p = '.'; // models often send "" for the project folder
    if (typeof p !== 'string' || p.includes('\0')) throw new Error('a relative path is needed');
    const abs = path.resolve(this.root, p);
    let real = abs;
    // The nearest existing parent decides, so a link inside the project cannot point outside it.
    // A link whose target does not exist is refused: writing through it would create the file wherever it points.
    for (let cur = abs; ; cur = path.dirname(cur)) {
      const st = fs.lstatSync(cur, { throwIfNoEntry: false });
      if (st) {
        if (st.isSymbolicLink() && !fs.existsSync(cur)) throw new Error(`"${this.relOf(cur)}" is a link to something that does not exist; r0 code does not follow it`);
        real = path.join(fs.realpathSync(cur), path.relative(cur, abs)); break;
      }
      if (cur === path.dirname(cur)) break;
    }
    if (!this.inside(real)) throw new Error(`"${p}" is outside the project folder ${this.root}`);
    return real;
  }
  /** Relative path with '/' on every system (Windows too), so the secret-file rules and what is shown are the same. */
  rel(abs: string) { return path.relative(this.root, abs).split(path.sep).join('/') || '.'; }
  private relOf(abs: string) { return this.inside(abs) ? this.rel(abs) : abs; }
  /** True for the root and paths below it (a name like "..notes" inside the root is fine). */
  inside(abs: string) { const r = path.relative(this.root, abs); return !path.isAbsolute(r) && r !== '..' && !r.startsWith('..' + path.sep); }
  /** Files that usually hold secrets need a yes before their content is read, also for an edit (its errors would tell). */
  private async secretOk(f: string): Promise<boolean> {
    if (!SECRETISH.test(this.rel(f)) || !fs.existsSync(f)) return true;
    return this.ask({ kind: 'secret', title: `Read ${this.rel(f)}?`, detail: 'This file usually holds secrets (keys, passwords). Its content would go to the model.' });
  }

  async call(name: string, a: any): Promise<string> {
    switch (name) {
      case 'list_files': return this.list(a?.path ?? '.', Math.min(6, Math.max(1, Number(a?.depth) || 2)));
      case 'read_file': return this.read(a?.path, a?.start_line, a?.end_line);
      case 'search': return this.search(String(a?.text ?? ''), a?.path ?? '.');
      case 'write_file': return this.write(a?.path, typeof a?.content === 'string' ? a.content : String(a?.content ?? ''));
      case 'edit_file': return this.edit(a?.path, a?.old_text, a?.new_text);
      case 'run_command': return this.run(String(a?.command ?? ''));
      default: throw new Error(`no tool called ${name}`);
    }
  }

  list(p: string, depth: number): string {
    const start = this.resolve(p), out: string[] = [];
    const walk = (dir: string, d: number) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name))) {
        if (out.length >= MAX_LIST) return;
        if (SKIP.has(e.name)) continue;
        const full = path.join(dir, e.name);
        out.push(this.rel(full) + (e.isDirectory() ? '/' : ''));
        if (e.isDirectory() && d > 1) walk(full, d - 1);
      }
    };
    walk(start, depth);
    return out.join('\n') + (out.length >= MAX_LIST ? `\n(stopped at ${MAX_LIST} entries)` : '') || '(empty)';
  }

  async read(p: unknown, s?: number, e?: number): Promise<string> {
    const f = this.resolve(p);
    if (!(await this.secretOk(f))) return 'The user did not allow reading this file.';
    const st = fs.statSync(f);
    if (st.isDirectory()) return this.list(this.rel(f), 1);
    // Only the start of a big file is read (a log of several GB would otherwise fill the memory first).
    const fd = fs.openSync(f, 'r'), buf = Buffer.alloc(Math.min(st.size, MAX_READ * 4));
    let got = 0; try { got = fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); }
    const text = buf.subarray(0, got).toString('utf8').slice(0, MAX_READ);
    if (text.includes('\0')) return '(binary file, not shown)';
    if (!s && !e) return text + (st.size > MAX_READ ? `\n(cut at ${MAX_READ} characters of ${st.size})` : '');
    const lines = text.split('\n'), a = Math.max(1, Number(s) || 1), b = Math.min(lines.length, Number(e) || lines.length);
    return lines.slice(a - 1, b).map((l, i) => `${a + i}: ${l}`).join('\n');
  }

  search(text: string, p: string): string {
    if (!text) throw new Error('text is empty');
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (hits.length >= 100) return;
        if (SKIP.has(e.name)) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { walk(full); continue; }
        // Links: only to a file inside the project, judged by both names; linked folders are not entered (loops).
        let real = full;
        if (e.isSymbolicLink()) { try { real = this.resolve(this.rel(full)); } catch { continue; } if (!fs.statSync(real).isFile()) continue; }
        else if (!e.isFile()) continue;
        if (SECRETISH.test(this.rel(full)) || SECRETISH.test(this.rel(real)) || fs.statSync(real).size > 2_000_000) continue; // never searched: secrets and big files
        const t = fs.readFileSync(real, 'utf8');
        if (t.includes('\0')) continue;
        t.split('\n').forEach((l, i) => { if (hits.length < 100 && l.includes(text)) hits.push(`${this.rel(full)}:${i + 1}: ${l.slice(0, 200)}`); });
      }
    };
    const start = this.resolve(p);
    fs.statSync(start).isDirectory() ? walk(start) : walk(path.dirname(start));
    return hits.join('\n') || 'no match';
  }

  private async change(f: string, after: string, what: string, secretChecked = false): Promise<string> {
    if (!secretChecked && !(await this.secretOk(f))) return 'The user did not allow opening this file. Nothing was written.';
    const before = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
    if (before === after) return 'No change: the file already has this content.';
    const d = diffLines(before ?? '', after, before === null ? '/dev/null' : this.rel(f), this.rel(f));
    if (!this.opts.autoApprove && !(await this.ask({ kind: 'write', title: `${what} ${this.rel(f)}?`, detail: d }))) return 'The user did not allow this change. Nothing was written.';
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, after);
    this.history.push({ what: `${what} ${this.rel(f)}`, files: [{ file: f, before }] });
    return `Done: ${what.toLowerCase()} ${this.rel(f)}.`;
  }
  async write(p: unknown, content: string) { const f = this.resolve(p); return this.change(f, content, fs.existsSync(f) ? 'Replace' : 'Create'); }
  async edit(p: unknown, oldText: unknown, newText: unknown) {
    const f = this.resolve(p);
    if (typeof oldText !== 'string' || !oldText || typeof newText !== 'string') throw new Error('old_text and new_text are needed');
    if (!(await this.secretOk(f))) return 'The user did not allow opening this file. Nothing was written.';
    const t = fs.readFileSync(f, 'utf8'), n = t.split(oldText).length - 1;
    if (n !== 1) throw new Error(n ? `old_text appears ${n} times; give more surrounding text` : 'old_text was not found; read the file again');
    return this.change(f, t.replace(oldText, () => newText), 'Edit', true);
  }

  async run(command: string): Promise<string> {
    if (!command.trim()) throw new Error('command is empty');
    if (!this.opts.autoApprove && !(await this.ask({ kind: 'command', title: 'Run this command?', detail: `${command}\n(in ${homeShort(this.root)})` }))) return 'The user did not allow this command. It was not run.';
    return runShell(command, this.root, this.opts.timeoutMs ?? 120_000);
  }

  /** Puts back the files of the last change. Commands cannot be undone. */
  undo(): string {
    const h = this.history.pop();
    if (!h) return 'Nothing to undo.';
    for (const { file, before } of h.files) { if (before === null) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, before); }
    return `Undone: ${h.what}.`;
  }
}

export function runShell(command: string, cwd: string, timeoutMs: number): Promise<string> {
  return new Promise((ok) => {
    const c = spawn(command, { cwd, shell: true, env: process.env });
    let out = '';
    const add = (b: Buffer) => { if (out.length < MAX_OUT) out += b.toString('utf8'); };
    c.stdout.on('data', add); c.stderr.on('data', add);
    const t = setTimeout(() => { c.kill('SIGKILL'); out += `\n(stopped after ${timeoutMs / 1000} s)`; }, timeoutMs);
    c.on('close', (code) => { clearTimeout(t); ok(`exit code ${code}\n${out.slice(0, MAX_OUT)}${out.length >= MAX_OUT ? '\n(output cut)' : ''}`); });
    c.on('error', (e) => { clearTimeout(t); ok(`could not start: ${e.message}`); });
  });
}
