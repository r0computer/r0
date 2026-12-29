// r0 code: the tools the model may call. Everything stays inside the folder the user chose (the root); paths that leave
// it, through ".." or a symbolic link, are refused. Reading is free, except files that usually hold secrets (.env, keys),
// which need a yes. Every file change and every command needs a yes by default, and is shown first: a change as a
// diff, a command as the exact text. Changes are remembered so /undo can put the files back.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

/** The folder as ~/... when it is inside the home folder (shorter, and no user name on screen). */
export function homeShort(p: string, home = os.homedir()): string {
  return home && (p === home || p.startsWith(home + path.sep)) ? '~' + p.slice(home.length) : p;
}
/** NIGHT-3ae: a folder that is not a project: the home folder, a folder that holds home folders (/home, /Users,
 *  C:\\Users) or the top of a drive. Started there (a new user opens a terminal and pastes the npx line), r0 code could
 *  read every file in it, documents, shell history and cloud logins included, and send them to the model. */
export function broadFolder(root: string, home = os.homedir()): 'home' | 'top' | undefined {
  const real = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const r = real(root), h = home ? real(home) : '';
  const same = (a: string, b: string) => (process.platform === 'win32' || process.platform === 'darwin' ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (h && same(r, h)) return 'home';
  if (path.dirname(r) === r) return 'top'; // / or C:\\
  if (h && same(r, path.dirname(h))) return 'top'; // /home, /Users, C:\\Users
  return undefined;
}
export const BROAD_NOTE = (kind: 'home' | 'top') => `This is ${kind === 'home' ? 'your home folder' : 'the top of this computer\'s folders'}, not a project. r0 code may read any file in it
(secret-looking files only after a yes) and send what it reads to the model.
Better: answer n, cd into a project folder and start again there, or name one: npx @r0computer/code ./my-project`;
import { diffLines } from './diff.ts';

/** NIGHT-3ao: the plain path inside a pasted one: outer quotes off, a file:// address as a path, and (not on Windows,
 *  where \\ separates folders) a shell's backslash escapes undone. undefined when nothing changes. */
export function unpasted(p: string): string | undefined {
  let s = p.trim();
  if (s.length >= 2 && s[0] === s[s.length - 1] && (s[0] === '"' || s[0] === "'")) s = s.slice(1, -1);
  if (/^file:\/\//i.test(s)) { try { s = fileURLToPath(s); } catch { /* not a file address */ } }
  if (process.platform !== 'win32') s = s.replace(/\\([ '"()&;!$`#*?[\]{}<>|~,=@%^+])/g, '$1');
  return s !== p ? s : undefined;
}

export interface Ask { (q: { kind: 'write' | 'command' | 'secret' | 'mcp'; title: string; detail: string }): Promise<boolean> }
export interface ToolDef { name: string; description: string; parameters: Record<string, unknown>; readOnly: boolean }

/** NIGHT-3m: replaces a file's content in one step. fs.writeFileSync empties the file first and then writes, so a full
 *  disk (ENOSPC) or a stop half way left the user's file empty or cut short, with the old text only in r0 code's memory.
 *  Now the new text goes into a temporary file next to it (same permissions), which is renamed over the file. Where no
 *  file can be made in that folder (a writable file in a folder that is not), the file is written in place as before;
 *  so it is on Windows when another program holds the file. A failed write leaves the file as it was and says so. */
export function replaceFile(f: string, data: string, io: Pick<typeof fs, 'openSync' | 'writeSync' | 'fsyncSync' | 'closeSync' | 'renameSync' | 'rmSync' | 'statSync' | 'writeFileSync'> = fs): void {
  const mode = io.statSync(f, { throwIfNoEntry: false })?.mode;
  const tmp = path.join(path.dirname(f), `.${path.basename(f)}.r0-${process.pid}-${Math.random().toString(36).slice(2, 8)}.tmp`);
  let fd: number;
  try { fd = io.openSync(tmp, 'wx', mode === undefined ? 0o666 : mode & 0o7777); }
  catch { io.writeFileSync(f, data); return; } // no new file possible in this folder: in place, as before
  try {
    const b = Buffer.from(data, 'utf8');
    for (let off = 0; off < b.length;) off += io.writeSync(fd, b, off, b.length - off);
    io.fsyncSync(fd);
  } catch (e) { try { io.closeSync(fd); } catch { /* closed */ } io.rmSync(tmp, { force: true }); throw e; }
  io.closeSync(fd);
  try { io.renameSync(tmp, f); }
  catch (e: any) {
    io.rmSync(tmp, { force: true });
    if (process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(e?.code)) { io.writeFileSync(f, data); return; }
    throw e;
  }
}
/** NIGHT-3o: for text that looks like a regular expression, a note that search took it literally, with the longest
 *  plain piece to search for instead; '' for ordinary text. */
export function regexHint(text: string): string {
  if (!/\\[swdbSWDB.()[\]|*+?{}]|\.\*|\.\+|\|\w|\w\||^\^|\w\$$|\[[^\]]*(?:\w-\w|\\)[^\]]*\]|\(\?/.test(text)) return '';
  const piece = text.split(/\\[swdbSWDB]|[\\^$.*+?()[\]{}|]+/).map((x) => x.trim()).sort((a, b) => b.length - a.length)[0] ?? '';
  return `(search takes plain text, not a regular expression: "${text.slice(0, 80)}" was searched letter for letter.${piece.length >= 2 ? ` Search for a plain piece instead, such as "${piece.slice(0, 60)}", or run grep -E with run_command.` : ' Run grep -E with run_command for a pattern.'})`;
}
const MAX_READ = 200_000, MAX_OUT = 30_000, MAX_LIST = 400;
export const SEARCH_MS = 8_000;
const SKIP = new Set(['.git', 'node_modules', 'dist', 'build', '.next', 'target', '__pycache__', '.venv', 'venv']);
/** Files that usually hold secrets: read only after a yes. */
export const SECRETISH = /(^|[\\/])(\.env(\..*)?|.*\.env|.*\.(pem|key|p12|pfx|keystore|jks)|id_(rsa|ed25519|ecdsa|dsa)(\.pub)?|\.npmrc|\.pypirc|\.netrc|credentials(\.json)?|\.git-credentials|\.pgpass|\.htpasswd|\.dockercfg|.*\.tfstate(\.backup)?|.*\.tfvars|\.?secrets?(\.[a-z]+)?|.*\.secrets?|\.envrc|\.dev\.vars(\..*)?|kubeconfig(\.[a-z]+)?|\.s3cfg|\.boto|.*\.kdbx|service[-_]?account.*\.json|\.docker[\\/]config\.json)$|(^|[\\/])\.[a-z_]*history$|(^|[\\/])(\.?secrets?|\.ssh|\.gnupg|\.kube|\.aws|\.azure|\.password-store|\.config[\\/](gh|gcloud|hub)|\.ethereum[\\/]keystore|\.foundry[\\/]keystores)[\\/]/i; // both separators (Windows); NIGHT-3e: direnv, wrangler, kube, docker, cloud keys, .ssh/.gnupg/.aws folders; NIGHT-3ae: shell and REPL histories (typed passwords, tokens), gh/gcloud/azure logins, pass, wallet keystores

export const TOOLS: ToolDef[] = [
  { name: 'list_files', readOnly: true, description: 'List files and folders under a folder of the project (relative path, default "."). Skips .git, node_modules, build output and what git ignores.', parameters: { type: 'object', properties: { path: { type: 'string' }, depth: { type: 'integer', minimum: 1, maximum: 6 } } } },
  { name: 'read_file', readOnly: true, description: 'Read a text file of the project. Optional 1-based line range; for a big file use one (without it only the first 200,000 characters come back).', parameters: { type: 'object', properties: { path: { type: 'string' }, start_line: { type: 'integer' }, end_line: { type: 'integer' } }, required: ['path'] } },
  { name: 'search', readOnly: true, description: 'Search the project files for a plain text (not a regular expression). Returns path:line: text, at most 100 hits (and how many there are in all). A path may name a folder or one file.', parameters: { type: 'object', properties: { text: { type: 'string' }, path: { type: 'string' } }, required: ['text'] } },
  { name: 'write_file', readOnly: false, description: 'Create or replace a whole file. The user sees the diff and must agree.', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'edit_file', readOnly: false, description: 'Replace one exact piece of text in a file with another. old_text must appear exactly once. The user sees the diff and must agree.', parameters: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['path', 'old_text', 'new_text'] } },
  { name: 'run_command', readOnly: false, description: 'Run a shell command in the project folder (for example tests or a build). Every command starts in the project folder: to work in a subfolder, use cd FOLDER && COMMAND in one command. The user sees the exact command and must agree. 120 s limit.', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
];

/** NIGHT-3aa: the folder when a command does nothing but change folder (cd, pushd, chdir, Set-Location, sl), '' for a
 *  bare `cd`; undefined for anything else (`cd src && npm test`, `cd src; ls` run as usual). */
export function onlyCd(command: string): string | undefined {
  const m = /^\s*(?:cd|pushd|chdir|set-location|sl)(?:\s+(?:-[a-z]+\s+)?("[^"]*"|'[^']*'|[^\s;&|<>]+))?\s*;?\s*$/i.exec(command);
  return m ? (m[1] ?? '') : undefined;
}
/** NIGHT-3z: "old_text appears 3 times" alone left the model guessing which one to widen (it often re-sent the same
 *  text, or rewrote the whole file). Now the lines are named, so it can read around them and add a line that differs. */
const WIDEN = 'Add a line above or below it that differs between these places (read_file with start_line and end_line shows them), so it appears once.';
export function linesText(lines: number[], max = 10): string {
  const shown = lines.slice(0, max), more = lines.length - shown.length;
  const list = shown.length === 1 ? `${shown[0]}` : `${shown.slice(0, -1).join(', ')}${more ? ', ' : ' and '}${shown.at(-1)}`;
  return `at lines ${list}${more ? ` and ${more} more` : ''}`;
}
/** The lines where each place of `o` in `t` starts (places do not overlap, as split() counts them). */
export function hitLines(t: string, o: string): number[] {
  const out: number[] = [];
  let line = 1, from = 0;
  for (let i = t.indexOf(o); i >= 0; i = t.indexOf(o, i + o.length)) {
    for (let k = t.indexOf('\n', from); k >= 0 && k < i; k = t.indexOf('\n', k + 1)) { line++; from = k + 1; }
    out.push(line);
  }
  return out;
}
export const manyText = (t: string, o: string, n: number) => `old_text appears ${n} times, ${linesText(hitLines(t, o))}. Nothing was changed. ${WIDEN}`;

/** NIGHT-3q: old_text that is not in the file exactly, as models often write it: with spaces at line ends that the file
 *  does not have (or without the ones it has), or with other indentation (tabs for spaces, 2 for 4). Whole lines only.
 *  Only line-end spaces differ, in one place: the edit is made there (the user still sees the diff and agrees). Only the
 *  indentation differs, in one place: not made (in Python or YAML indentation is meaning), and the error quotes those
 *  lines as the file has them, so the next try matches. Otherwise the usual "not found". */
export function nearMatch(t: string, oldText: string, newText: string): { text?: string; why: string } {
  const NOT = 'old_text was not found; read the file again';
  const eol = t.includes('\r\n') ? '\r\n' : '\n';
  const lead = /^(?:\r?\n)*/.exec(oldText)![0], trail = /(?:\r?\n)*$/.exec(oldText)![0];
  const want = oldText.slice(lead.length, oldText.length - trail.length).split(/\r?\n/);
  if (!want.join('').trim()) return { why: NOT };
  // the file's lines with where each starts, so the matched part can be cut out exactly
  const lines: string[] = [], at: number[] = [];
  for (let i = 0; ; ) { const j = t.indexOf('\n', i); const end = j < 0 ? t.length : j; at.push(i); lines.push(t.slice(i, end).replace(/\r$/, '')); if (j < 0) break; i = j + 1; }
  const find = (norm: (l: string) => string) => {
    const w = want.map(norm), hits: number[] = [];
    for (let i = 0; i + w.length <= lines.length; i++) if (w.every((x, k) => norm(lines[i + k]) === x)) hits.push(i);
    return hits;
  };
  const trailing = find((l) => l.replace(/\s+$/, ''));
  if (trailing.length === 1) {
    const i = trailing[0], s = at[i], e = at[i + want.length - 1] + lines[i + want.length - 1].length;
    let nt = newText;
    if (lead && nt.startsWith(lead)) nt = nt.slice(lead.length); // the newlines around old_text are not part of the match
    if (trail && nt.endsWith(trail)) nt = nt.slice(0, nt.length - trail.length);
    if (eol === '\r\n') nt = nt.replace(/\r?\n/g, '\r\n');
    return { text: t.slice(0, s) + nt + t.slice(e), why: '' };
  }
  if (trailing.length > 1) return { why: `old_text appears ${trailing.length} times (when spaces at line ends are not counted), ${linesText(trailing.map((i) => i + 1))}. Nothing was changed. ${WIDEN}` };
  const indent = find((l) => l.trim());
  if (indent.length === 1) {
    const i = indent[0], quote = lines.slice(i, i + want.length).slice(0, 40).map((l) => l.length > 300 ? l.slice(0, 300) + '...' : l).join('\n');
    const tabs = /^\t/m.test(quote) ? 'tabs' : 'spaces';
    return { why: `old_text was not found exactly: lines ${i + 1}-${i + want.length} match it except for the indentation (the file indents with ${tabs}). Nothing was changed. Use those lines as the file has them:\n${quote}` };
  }
  if (indent.length > 1) return { why: `old_text was not found exactly; it matches ${indent.length} places when indentation is not counted. Read the file again and copy the lines as they are` };
  return { why: NOT };
}

/** NIGHT-50c: `abs` with each missing part replaced by the one name in its folder that is the same text in another
 *  Unicode form (NFC/NFD), or undefined when there is none or more than one. */
export function sameForm(abs: string): string | undefined {
  const parts: string[] = [];
  let cur = abs;
  while (!fs.existsSync(cur)) { const up = path.dirname(cur); if (up === cur) return undefined; parts.unshift(path.basename(cur)); cur = up; }
  let changed = false;
  for (let i = 0; i < parts.length; i++) {
    let names: string[] = [];
    try { names = fs.readdirSync(cur); } catch { /* unreadable: the rest as given */ }
    const want = parts[i].normalize('NFC'), hit = names.filter((n) => n !== parts[i] && n.normalize('NFC') === want);
    if (hit.length !== 1 || names.includes(parts[i])) return changed ? path.join(cur, ...parts.slice(i)) : undefined;
    cur = path.join(cur, hit[0]); changed = true;
  }
  return changed ? cur : undefined;
}

export class Workspace {
  readonly root: string;
  /** Undo stack: each entry is the files one change touched, with their content before (null: did not exist). */
  readonly history: { what: string; files: { file: string; before: string | null; after?: string }[] }[] = [];
  constructor(root: string, readonly ask: Ask, readonly opts: { autoApprove?: boolean; timeoutMs?: number; searchMs?: number } = {}) { this.root = fs.realpathSync(root); }
  /** NIGHT-3ai: each file's content (SHA-256) as r0 code last read, wrote or put back; write_file of a file that changed
   *  since then (saved in the user's editor, changed by a command or /format) would replace it from older text. */
  private known = new Map<string, string>();
  private remember(f: string, content?: Buffer | string | null) {
    try {
      if (content === null || (content === undefined && !fs.existsSync(f))) { this.known.delete(f); return; }
      if (content === undefined && fs.statSync(f).size > 50_000_000) { this.known.delete(f); return; }
      this.known.set(f, createHash('sha256').update(content ?? fs.readFileSync(f)).digest('hex'));
    } catch { this.known.delete(f); }
  }
  /** NIGHT-3ai: true when r0 code read or wrote f before and its content is different now. */
  changedSinceRead(f: string): boolean {
    const k = this.known.get(f);
    if (!k) return false;
    try { return fs.statSync(f).size <= 50_000_000 && createHash('sha256').update(fs.readFileSync(f)).digest('hex') !== k; } catch { return false; }
  }

  /** The absolute path inside the root, or an error. Follows symbolic links of existing parts. */
  resolve(p: unknown): string {
    if (p === undefined || p === null || (typeof p === 'string' && !p.trim())) p = '.'; // models often send "" for the project folder
    if (typeof p !== 'string' || p.includes('\0')) throw new Error('a relative path is needed');
    // NIGHT-3p: "~/..." means the home folder, as in a shell; taken as a folder named "~" inside the project, a write
    // there made a stray "~" folder. Expanded, the usual inside-the-project check decides.
    const tilde = (x: string) => (x === '~' || x.startsWith('~/') || x.startsWith('~\\') ? path.join(os.homedir(), x.slice(1)) : x);
    let abs = path.resolve(this.root, tilde(p));
    // NIGHT-3ao: a path as a terminal pastes it (a file dragged in: My\ Project/a\ b.ts, or in quotes) or as a file://
    // address; the model passes it on as typed and it did not exist. The plain form is used when it exists (or, for a
    // new file, when only its folder does).
    if (!fs.existsSync(abs)) {
      const u = unpasted(p);
      if (u !== undefined) { const a2 = path.resolve(this.root, tilde(u)); if (fs.existsSync(a2) || (fs.existsSync(path.dirname(a2)) && !fs.existsSync(path.dirname(abs)))) abs = a2; }
    }
    // NIGHT-50c: a name with accents or Hangul can be stored in two Unicode forms that look the same (macOS, and zip
    // or git checkouts made there, keep é as e + accent). The model always sends one form; the name on disk is used.
    if (!fs.existsSync(abs)) abs = sameForm(abs) ?? abs;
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
    // NIGHT-3v: a path that does not exist came back as Node's "ENOENT: no such file or directory, stat '/home/you/...'"
    // (the full home path went to the model, and nothing said what is there), and list_files said "1 folder could not
    // be read". Now: the path as the model gave it, the nearest names that do exist, and nothing else.
    if (['read_file', 'edit_file', 'list_files', 'search'].includes(name)) {
      const given = name === 'list_files' || name === 'search' ? a?.path ?? '.' : a?.path;
      if (typeof given === 'string' && given) {
        const f = this.resolve(given);
        if (!fs.existsSync(f)) throw new Error(this.missing(f));
        if (name === 'list_files' && !fs.statSync(f).isDirectory()) return `${this.rel(f)} is a file, not a folder: read_file reads it.`;
      }
    }
    // NIGHT-3w: a write or an edit aimed at a folder gave Node's "EISDIR: illegal operation on a directory", and a
    // write_file call without content (a call cut off at the model's output limit) replaced the file with nothing.
    if (name === 'write_file' || name === 'edit_file') {
      if (typeof a?.path !== 'string' || !a.path.trim()) throw new Error('path is empty: give the file to change, relative to the project folder. Nothing was written.');
      const f = this.resolve(a.path);
      if (fs.existsSync(f) && fs.statSync(f).isDirectory()) throw new Error(`${this.rel(f)} is a folder, not a file. Nothing was written. Give a file path inside it.`);
      if (name === 'write_file' && (a.content === undefined || a.content === null)) throw new Error(`write_file came without content (the call may have been cut off at the output limit), so ${this.rel(f)} was not written. Nothing was written. For a big file, write a smaller part with edit_file, or the file in pieces.`);
    }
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

  /** NIGHT-3v: what to say about a path that does not exist: similar names in the nearest folder that does. */
  missing(f: string): string {
    const rel = this.rel(f);
    let dir = path.dirname(f);
    while (dir.length > this.root.length && !fs.existsSync(dir)) dir = path.dirname(dir);
    const where = path.dirname(f) === dir ? '' : ` The folder ${this.rel(path.dirname(f))} does not exist either; the nearest one that does is ${this.rel(dir) === '.' ? 'the project folder' : this.rel(dir)}.`;
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { /* unreadable */ }
    const want = path.basename(path.dirname(f) === dir ? f : path.relative(dir, f).split(path.sep)[0]).toLowerCase(), stem = (n: string) => n.toLowerCase().replace(/\.[^.]*$/, '');
    const near = names.filter((n) => { const l = n.toLowerCase(); return l === want || stem(n) === stem(want) || editDistance(l, want) <= Math.max(1, Math.min(2, Math.floor(want.length / 4))); }).slice(0, 5);
    const show = (n: string) => this.rel(path.join(dir, n));
    return `${rel} does not exist. Nothing was read or changed.${where}${near.length ? ` Similar name${near.length > 1 ? 's' : ''} there: ${near.map(show).join(', ')}.` : ` No similar name in ${this.rel(dir) === '.' ? 'the project folder' : this.rel(dir)}: list_files shows what is there.`}`;
  }

  /** NIGHT-3k: what git ignores in this project (.gitignore, .git/info/exclude, the global excludes), as paths relative
   *  to the project folder with '/' (folders end in '/'). Search and list leave them out, as `git grep` would: build
   *  output, coverage, caches, logs and vendored copies otherwise filled the model's context. Not a git project, or no
   *  git: undefined, and only the fixed SKIP folders are left out. Asked once per call (the files change). */
  private gitIgnored(): Set<string> | undefined {
    try {
      const out = execFileSync('git', ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'], { cwd: this.root, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20, windowsHide: true, env: commandEnv() });
      return new Set(out.toString('utf8').split('\0').filter(Boolean));
    } catch { return undefined; }
  }
  private isIgnored(ign: Set<string> | undefined, full: string, dir: boolean): boolean {
    if (!ign?.size) return false;
    const r = path.relative(this.root, full).split(path.sep).join('/');
    return dir ? ign.has(r + '/') : ign.has(r);
  }

  list(p: string, depth: number): string {
    const start = this.resolve(p), out: string[] = [], ign = this.gitIgnored();
    let hidden = 0, ignored = 0;
    const walk = (dir: string, d: number) => {
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { hidden++; return; } // NIGHT-3: unreadable folder
      for (const e of entries.sort((x, y) => x.name.localeCompare(y.name))) {
        if (out.length >= MAX_LIST) return;
        if (SKIP.has(e.name)) continue;
        const full = path.join(dir, e.name);
        if (this.isIgnored(ign, full, e.isDirectory())) { ignored++; continue; }
        out.push(this.rel(full) + (e.isDirectory() ? '/' : ''));
        if (e.isDirectory() && d > 1) walk(full, d - 1);
      }
    };
    walk(start, depth);
    return (out.join('\n') + (out.length >= MAX_LIST ? `\n(stopped at ${MAX_LIST} entries)` : '') + (hidden ? `\n(${hidden} folder${hidden === 1 ? '' : 's'} could not be read)` : '') + (ignored ? `\n(${ignored} entr${ignored === 1 ? 'y' : 'ies'} ignored by git left out; read_file still reads them by name)` : '')).trim() || '(empty)';
  }

  async read(p: unknown, s?: number, e?: number): Promise<string> {
    const f = this.resolve(p);
    if (!(await this.secretOk(f))) return 'The user did not allow reading this file.';
    const st = fs.statSync(f);
    if (st.isDirectory()) return this.list(this.rel(f), 1);
    this.remember(f);
    // Only the start of a big file is read (a log of several GB would otherwise fill the memory first).
    const fd = fs.openSync(f, 'r'), buf = Buffer.alloc(Math.min(st.size, MAX_READ * 4));
    let got = 0; try { got = fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); }
    const text = buf.subarray(0, got).toString('utf8').slice(0, MAX_READ);
    if (text.includes('\0')) {
      // NIGHT-3ab: UTF-16 text (Windows PowerShell 5 writes it with >, Notepad's "Unicode") has a zero byte in every
      // other place and was called binary; it is shown converted. A real binary is named, with its size.
      const u = utf16Text(buf.subarray(0, got));
      if (u === undefined) return binaryText(this.rel(f), buf.subarray(0, got), st.size);
      const note = `(${this.rel(f)} is UTF-16 text, shown converted; r0 code does not change UTF-16 files: convert it to UTF-8 first, or write a new file)`;
      if (!s && !e) return `${note}\n${u.slice(0, MAX_READ)}`;
      const lines = u.split(/\r?\n/), a = Math.max(1, Math.floor(Number(s)) || 1), b = Math.min(lines.length, Math.floor(Number(e)) || Infinity);
      return `${note}\n${lines.slice(a - 1, b).map((l, i) => `${a + i}: ${l}`).join('\n')}`.slice(0, MAX_READ);
    }
    if (!s && !e) return st.size > MAX_READ && text.length >= MAX_READ ? cutWhole(text, st.size) : text;
    return readLines(f, Math.max(1, Math.floor(Number(s)) || 1), Math.floor(Number(e)) || Infinity);
  }

  search(text: string, p: string): string {
    if (!text) throw new Error('text is empty');
    const hits: string[] = [], loose: string[] = [], lc = text.toLowerCase(); // NIGHT-3o: lines that match ignoring case
    // NIGHT-3: a very large project (or a slow disk) must not hold the terminal for minutes: the search stops after
    // SEARCH_MS and says how far it got, so the model can search a smaller folder
    const limit = this.opts.searchMs ?? SEARCH_MS, until = Date.now() + limit; let files = 0, late = false, unread = 0, big = 0, ignored = 0;
    const ign = this.gitIgnored();
    // NIGHT-3y: past 100 hits the search went on counting, not stopping, so the answer says how many there are (a model
    // renaming every use read the first 100 as all of them)
    let all = 0; const inFiles = new Set<string>();
    const scan = (full: string, real: string) => {
      let t: string;
      try {
        if (SECRETISH.test(this.rel(full)) || SECRETISH.test(this.rel(real))) return; // never searched: secrets
        if (fs.statSync(real).size > 2_000_000) { big++; return; } // nor big files, but the answer says so (NIGHT-3c)
        t = fs.readFileSync(real, 'utf8');
      } catch { unread++; return; }
      if (t.includes('\0')) return;
      t.split('\n').forEach((l, i) => {
        if (l.includes(text)) { all++; inFiles.add(full); if (hits.length < 100) hits.push(`${this.rel(full)}:${i + 1}: ${around(l, l.indexOf(text), text.length)}`); }
        else if (!hits.length && loose.length < 100 && l.toLowerCase().includes(lc)) loose.push(`${this.rel(full)}:${i + 1}: ${around(l, l.toLowerCase().indexOf(lc), lc.length)}`);
      });
    };
    const walk = (dir: string) => {
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { unread++; return; }
      for (const e of entries) {
        if (late) return;
        if ((++files & 63) === 0 && Date.now() > until) { late = true; return; }
        if (SKIP.has(e.name)) continue;
        const full = path.join(dir, e.name);
        if (this.isIgnored(ign, full, e.isDirectory())) { ignored++; continue; }
        if (e.isDirectory()) { walk(full); continue; }
        // Links: only to a file inside the project, judged by both names; linked folders are not entered (loops).
        let real = full;
        if (e.isSymbolicLink()) { try { real = this.resolve(this.rel(full)); } catch { continue; } if (!fs.statSync(real).isFile()) continue; }
        else if (!e.isFile()) continue;
        scan(full, real);
      }
    };
    const start = this.resolve(p);
    // NIGHT-3y: a path that names one file searches that file (it searched the whole folder the file is in)
    if (fs.statSync(start).isDirectory()) walk(start); else scan(start, start);
    const more = all > hits.length ? `(${hits.length} of ${late ? 'at least ' : ''}${all} matching lines shown, in ${inFiles.size} file${inFiles.size === 1 ? '' : 's'}: search a longer text or a smaller folder for the rest)` : '';
    const notes = [more, late ? `(stopped after ${limit / 1000} s and ${files} entries: search a smaller folder for the rest)` : '', unread ? `(${unread} file${unread === 1 ? '' : 's'} or folder${unread === 1 ? '' : 's'} could not be read)` : '', big ? `(${big} file${big === 1 ? '' : 's'} over 2 MB not searched: read_file with a line range reads them)` : '', ignored ? `(${ignored} file${ignored === 1 ? '' : 's'} or folder${ignored === 1 ? '' : 's'} ignored by git not searched)` : ''].filter(Boolean).join('\n');
    // NIGHT-3o: models send regular expressions (foo|bar, function\s+\w+) although the tool says plain text, and read
    // "no match" as "not in the project". Say what was searched, and offer lines that differ only in letter case.
    if (!hits.length && loose.length) return [`no exact match for "${text.slice(0, 80)}"; these lines match when letter case is ignored:`, loose.join('\n'), notes].filter(Boolean).join('\n');
    const rx = !hits.length ? regexHint(text) : '';
    return [hits.join('\n') || (late ? 'no match so far' : 'no match'), rx, notes].filter(Boolean).join('\n');
  }

  private async change(f: string, after: string, what: string, secretChecked = false): Promise<string> {
    if (!secretChecked && !(await this.secretOk(f))) return 'The user did not allow opening this file. Nothing was written.';
    const raw = fs.existsSync(f) ? fs.readFileSync(f) : null, before = raw ? raw.toString('utf8') : null;
    // NIGHT-3c: a file that is not UTF-8 text (Latin-1, UTF-16, binary) would come back with every other non-ASCII
    // byte turned into U+FFFD, and undo could not bring it back: such a file is never changed.
    if (raw && (raw.includes(0) || !Buffer.from(before!, 'utf8').equals(raw))) return `${this.rel(f)} is not UTF-8 text, so r0 code does not change it (writing it back would damage its other characters). Nothing was written. Convert it to UTF-8 first, or change it yourself.`;
    if (before === after) return 'No change: the file already has this content.';
    const d = diffLines(before ?? '', after, before === null ? '/dev/null' : this.rel(f), this.rel(f));
    // NIGHT-3ad: a file inside .git is not one of the project's files: git runs .git/hooks/* as programs (at the next
    // commit, checkout or push) and .git/config can name commands it runs. Said above the change, before the yes.
    const gitWarn = /^\.git(\/|$)/.test(this.rel(f)) ? `Careful: ${this.rel(f)} is inside .git, not one of your project's files. ${/^\.git\/hooks\//.test(this.rel(f)) ? 'Git runs this file as a program at the next commit, checkout or push.' : 'Git reads it, and a setting in .git/config can make git run a command.'} Allow it only if you asked for this.\n` : '';
    if (!this.opts.autoApprove && !(await this.ask({ kind: 'write', title: `${what} ${this.rel(f)}?`, detail: gitWarn + d }))) return 'The user did not allow this change. Nothing was written.';
    // NIGHT-3i: the file was saved by someone else (the user's editor, a running build) while the question was open:
    // writing now would throw that work away unseen, and /undo would bring back the older text. Read it again first.
    const now = fs.existsSync(f) ? fs.readFileSync(f) : null;
    if (raw === null ? now !== null : now === null || !now.equals(raw)) return `${this.rel(f)} changed on disk while the user was being asked (saved in an editor?), so the change shown was not written. Nothing was written. Read the file again and propose the change on its current text.`;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    try { replaceFile(f, after); }
    catch (e: any) { return `${this.rel(f)} could not be written (${e?.code ?? e?.message ?? e}${e?.code === 'ENOSPC' ? ': the disk is full' : ''}). The file is unchanged. Nothing was written.`; }
    this.remember(f, after);
    this.history.push({ what: `${what} ${this.rel(f)}`, files: [{ file: f, before, after }] });
    return `Done: ${what.toLowerCase()} ${this.rel(f)}.`;
  }
  async write(p: unknown, content: string) {
    const f = this.resolve(p);
    if (!fs.existsSync(f)) return this.change(f, content, 'Create');
    // NIGHT-3ai: the model read the file, then the user saved it in an editor (or a command or /format changed it): the
    // whole new text comes from the older version, so the user's change would go, and with autoApprove nobody is asked.
    if (this.changedSinceRead(f)) return `Not written: ${this.rel(f)} changed on disk after r0 code last read it (saved in an editor, or changed by a command or /format), so replacing the whole file from the older text would throw that change away. Nothing was written. Read the file again, then use edit_file for the part that changes, or write the whole file from its current text.`;
    const lazy = typeof content === 'string' ? placeholderLine(content, fs.statSync(f).size <= 50_000_000 ? fs.readFileSync(f, 'utf8') : '') : undefined;
    if (lazy) return `Not written: the new text of ${this.rel(f)} has a placeholder line instead of code ("${lazy.trim().slice(0, 80)}"), so writing it would delete what that line stands for. Nothing was written. Use edit_file for the part that changes, or write the whole file with every line.`;
    // NIGHT-3c: replacing a file that uses Windows line ends with text in plain newlines keeps its CRLF (else the
    // diff to approve shows every line changed)
    let after = content;
    if (typeof content === 'string' && !content.includes('\r') && content.includes('\n') && fs.statSync(f).size <= 50_000_000) {
      const t = fs.readFileSync(f, 'utf8'), lf = (t.match(/\n/g) ?? []).length;
      if (lf && (t.match(/\r\n/g) ?? []).length === lf) after = content.replace(/\n/g, '\r\n');
    }
    // NIGHT-3t: models write a whole file without the byte order mark it started with and without its last line end;
    // keeping both means the diff shows only the real change (no invisible first-line change, no "No newline at end of
    // file" in git). A file that had neither is written as given.
    if (typeof after === 'string' && after && fs.statSync(f).size <= 50_000_000) {
      const t = fs.readFileSync(f, 'utf8');
      if (t.startsWith('\uFEFF') && !after.startsWith('\uFEFF')) after = '\uFEFF' + after;
      const end = t.endsWith('\r\n') ? '\r\n' : t.endsWith('\n') ? '\n' : '';
      if (end && !after.endsWith('\n')) after += after.includes('\r\n') || end === '\r\n' && !after.includes('\n') ? '\r\n' : '\n';
    }
    return this.change(f, after, 'Replace');
  }
  async edit(p: unknown, oldText: unknown, newText: unknown) {
    const f = this.resolve(p);
    if (typeof oldText !== 'string' || !oldText || typeof newText !== 'string') throw new Error('old_text and new_text are needed');
    if (!(await this.secretOk(f))) return 'The user did not allow opening this file. Nothing was written.';
    const t = fs.readFileSync(f, 'utf8');
    if (t.includes('\uFFFD') && !Buffer.from(t, 'utf8').equals(fs.readFileSync(f))) return this.change(f, t, 'Edit', true); // not UTF-8: change() refuses and says why
    // NIGHT-3c: a file with Windows line ends (CRLF) and an old_text written with plain newlines, as models write it:
    // match it with CRLF and keep the file's line ends in the new text.
    const crlf = !t.includes(oldText) && oldText.includes('\n') && !oldText.includes('\r') && t.includes('\r\n');
    const o = crlf ? oldText.replace(/\n/g, '\r\n') : oldText, nt = crlf ? newText.replace(/\r?\n/g, '\r\n') : newText;
    const n = t.split(o).length - 1;
    if (n === 0) { const near = nearMatch(t, oldText, newText); if (near.text !== undefined) return this.change(f, near.text, 'Edit', true); throw new Error(near.why); }
    if (n !== 1) throw new Error(manyText(t, o, n));
    return this.change(f, t.replace(o, () => nt), 'Edit', true);
  }

  async run(command: string): Promise<string> {
    if (!command.trim()) throw new Error('command is empty');
    // NIGHT-3aa: `cd frontend` as a command of its own, then `npm test` as the next: every command starts in the project
    // folder again, so the second ran in the wrong place (and the user was asked twice). Said at once, nothing run.
    const dir = onlyCd(command);
    if (dir !== undefined) return `Not run, and the user was not asked: every command starts in the project folder, so "${command.trim()}" on its own changes nothing for the next command. Put it in the same command, for example: ${dir ? `cd ${dir} && ` : 'cd FOLDER && '}npm test`;
    // NIGHT-3af: `cat .env`, `env` or `echo $GITHUB_TOKEN` were asked like any command, while read_file asks with a
    // warning for the same file; the question now says it, and such a command is asked even with autoApprove
    const there = (t: string) => { try { return fs.existsSync(path.resolve(this.root, t.replace(/^~(?=[\\/]|$)/, os.homedir()))); } catch { return false; } };
    // NIGHT-3ah: a command whose loss /undo cannot bring back (rm, git reset --hard, push --force, > onto a file) says so
    // above it, with the files git shows as not committed, and is asked even with autoApprove
    const careful = secretCommandNote(command, there) + lossNote(command, there, () => gitUncommitted(this.root));
    if ((careful || !this.opts.autoApprove) && !(await this.ask({ kind: 'command', title: 'Run this command?', detail: `${careful}${command}\n(in ${homeShort(this.root)})` }))) return 'The user did not allow this command. It was not run.';
    return runShell(command, this.root, this.opts.timeoutMs ?? 120_000, this.signal);
  }
  /** NIGHT-3: the current turn's stop signal (Ctrl+C): a running command and everything it started is stopped */
  signal?: AbortSignal;
  /** NIGHT-3g: what the user typed instead of y or n at the last Allow? question (a refusal with a reason); the agent
   *  adds it to the tool result so the model can do it the user's way, then clears it. */
  note?: string;

  /** NIGHT-3f: a change r0 code made by other means (/format) goes on the undo list too, so /undo first takes the
   *  formatting back and then the change before it still works (it was refused, the file having changed since). */
  record(what: string, before: Map<string, string | null>): number {
    const files = [...before].map(([file, b]) => ({ file, before: b, after: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null }))
      .filter((x) => x.after !== x.before).map((x) => ({ file: x.file, before: x.before, after: x.after ?? undefined }));
    if (files.length) this.history.push({ what, files });
    return files.length;
  }

  /** Puts back the files of the last change. Commands cannot be undone. NIGHT-3d: a file changed again after r0 code
   *  wrote it (by the user in an editor, a command, /format) is not put back, as that would throw the later work away
   *  without a word; `force` does it anyway. */
  undo(force = false): string {
    const h = this.history.at(-1);
    if (!h) return 'Nothing to undo.';
    if (!force) {
      const moved = h.files.filter(({ file, after }) => after !== undefined && (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null) !== after);
      if (moved.length) return `Not undone: ${moved.map((x) => this.rel(x.file)).join(', ')} changed after r0 code wrote ${moved.length === 1 ? 'it' : 'them'} (by you, a command or /format). Undo would throw those later changes away. Nothing was put back. /undo force puts back the version from before "${h.what}" anyway.`;
    }
    this.history.pop();
    for (const { file, before } of h.files) { if (before === null) fs.rmSync(file, { force: true }); else replaceFile(file, before); this.remember(file, before); }
    return `Undone: ${h.what}.`;
  }
}

/** NIGHT-3af: a plain warning line for a command that would put secrets in front of the model: it names a file that
 *  usually holds secrets (the same list read_file asks for; example/sample/template copies left out), prints the whole
 *  environment, or prints a variable whose name looks like a secret. '' for anything else. `exists` tells whether a bare
 *  word (no dot, slash or ~) is a file in the project, so `gh secret list` is not taken for the file "secret". */
const PRINTS = /^(echo|printf|printenv|print|write-output|write-host|say)$/i;
const SECRET_VAR = /(KEY|TOKEN|SECRET|PASS(WORD|WD)?|PRIVATE|CREDENTIAL|MNEMONIC|SEED|AUTH)/i;
export function secretCommandNote(command: string, exists: (word: string) => boolean = () => false): string {
  const files = new Set<string>(), vars = new Set<string>();
  let envDump = /\bprocess\.env\b(?!\s*[.\[?])|\bos\.environ\b(?!\s*[.\[])|GetEnvironmentVariables\s*\(|(^|[\s;|&(])(get-childitem|gci|ls|dir)\s+\$?env:(?=\s|$|[;|&)])/i.test(command);
  for (const seg of command.split(/\|\||&&|[|;&\n]/)) {
    const words = seg.trim().split(/\s+/).filter(Boolean);
    while (words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]) || /^(sudo|exec|command|time|nohup)$/.test(words[0]))) words.shift();
    const [cmd = '', ...args] = words, name = cmd.toLowerCase(), plain = args.filter((a) => !a.startsWith('-'));
    if ((name === 'env' || name === 'printenv') && !plain.length) envDump = true;
    if (['export', 'set', 'declare', 'typeset'].includes(name) && args.every((a) => /^-[px]+$/.test(a))) envDump = true;
    if (name === 'printenv') for (const a of plain) if (SECRET_VAR.test(a)) vars.add(a);
    if (PRINTS.test(name)) for (const m of seg.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?|%([A-Za-z_][A-Za-z0-9_]*)%|\$env:([A-Za-z_][A-Za-z0-9_]*)/gi)) {
      const v = m[1] ?? m[2] ?? m[3];
      if (SECRET_VAR.test(v) && !/^env$/i.test(v)) vars.add(m[0].startsWith('%') ? `%${v}%` : m[0].startsWith('$env:') || m[0].startsWith('$Env:') ? m[0] : `$${v}`);
    }
  }
  for (let w of command.split(/[\s'"`()\[\]{},;|&<>=]+/)) {
    w = w.replace(/^[A-Za-z0-9_.-]*:(?![\\/])/, '').replace(/^\.\//, ''); // git show HEAD:.env, ./.env (not C:\)
    if (!w || !SECRETISH.test(w) || /\.(example|sample|template|dist)$/i.test(w)) continue;
    if (/[./\\~]/.test(w) || exists(w)) files.add(w);
  }
  const list = (xs: string[]) => { const s = xs.slice(0, 3); return (s.length > 1 ? `${s.slice(0, -1).join(', ')} and ${s[s.length - 1]}` : s[0]) + (xs.length > 3 ? ` (and ${xs.length - 3} more)` : ''); };
  const parts: string[] = [];
  if (files.size) parts.push(`names ${list([...files])}, ${files.size === 1 ? 'a file that usually holds' : 'files that usually hold'} secrets (keys, passwords)`);
  if (envDump) parts.push('prints your environment variables, which often hold tokens and keys');
  if (vars.size) parts.push(`prints ${list([...vars])}, ${vars.size === 1 ? 'a name that looks' : 'names that look'} like a secret`);
  if (!parts.length) return '';
  return `Careful: this command ${parts.join('; it also ')}. Whatever it prints goes to the model. Allow it only if you asked for this.\n`;
}

/** NIGHT-3ah: a plain warning line for a command whose loss /undo cannot bring back: it deletes files (rm, del,
 *  Remove-Item, find -delete), throws away work git has not committed (reset --hard, checkout/restore of files, clean
 *  -f, stash drop/clear, branch -D), rewrites history on a remote (push --force) or replaces a file that exists with
 *  `>`. Such commands were asked like `npm test`, and a quick "y" lost a day's work. `exists` tells whether a path is
 *  a file in the project; `uncommitted` lists what git shows as not committed ('' for anything else). */
export function lossNote(command: string, exists: (p: string) => boolean = () => false, uncommitted: () => string[] = () => []): string {
  const del: string[] = [], gitLoss: string[] = [], pushes: string[] = [], replaced: string[] = [];
  let untrackedOnly = true;
  const shortCmd = (s: string) => (s.length > 60 ? s.slice(0, 60) + '…' : s);
  const unq = (w: string) => w.replace(/^(['"])(.*)\1$/, '$2');
  for (const raw of command.split(/\|\||&&|[|;&\n]/)) {
    const seg = raw.trim();
    const words = seg.split(/\s+/).filter(Boolean).map(unq);
    while (words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]) || /^(sudo|exec|command|time|nohup|xargs|doas)$/.test(words[0]))) words.shift();
    while (words.length && /^-/.test(words[0])) words.shift(); // xargs -0 rm
    const [cmd = '', ...args] = words, name = cmd.toLowerCase().replace(/\.exe$/, ''), plain = args.filter((a) => !/^[-\/][A-Za-z]/.test(a) || /^\/[^A-Za-z]|^\/[A-Za-z0-9_.-]+\//.test(a));
    if (['rm', 'unlink', 'shred', 'del', 'erase', 'remove-item', 'ri'].includes(name) || ((name === 'rd' || name === 'rmdir') && args.some((a) => /^\/s$/i.test(a)))) {
      if (plain.length || name === 'rm') del.push(shortCmd(seg));
    } else if (name === 'find' && args.some((a) => a === '-delete' || a === '-exec' && /\brm\b/.test(seg))) del.push(shortCmd(seg));
    else if (name === 'git') {
      const g = [...args];
      while (g.length && /^-/.test(g[0])) { const o = g.shift()!; if ((o === '-C' || o === '-c') && g.length) g.shift(); }
      const [sub = '', ...ga] = g, has = (re: RegExp) => ga.some((a) => re.test(a));
      const lose = () => { gitLoss.push(shortCmd(seg)); if (sub !== 'clean') untrackedOnly = false; };
      if (sub === 'reset' && has(/^--(hard|merge|keep)$/)) lose();
      else if (sub === 'checkout' && (has(/^(--|\.|-f|--force|:\/)$/) || ga.some((a) => !/^-/.test(a) && exists(a)))) lose();
      else if (sub === 'restore' && (!has(/^(--staged|-S)$/) || has(/^(--worktree|-W)$/)) && ga.some((a) => !/^-/.test(a))) lose();
      else if (sub === 'clean' && has(/^(-[a-z]*f[a-z]*|--force)$/i) && !has(/^(-[a-z]*n[a-z]*|--dry-run)$/i)) lose();
      else if (sub === 'stash' && /^(drop|clear)$/.test(ga[0] ?? '')) lose();
      else if (sub === 'branch' && (has(/^-[a-zA-Z]*D[a-zA-Z]*$/) || (has(/^(-d|--delete)$/) && has(/^(-f|--force)$/)))) lose();
      else if (sub === 'push' && (has(/^(-f|--force|--force-with-lease(=.*)?|--force-if-includes|--mirror|--delete|-d)$/) || ga.some((a) => /^\+[^\s]/.test(a) || /^:[^\s]/.test(a)))) pushes.push(shortCmd(seg));
    }
    for (const m of seg.matchAll(/(?:^|[^>&0-9<])(?:&)?>(?![>&|])\s*("[^"]+"|'[^']+'|[^\s;|&<>]+)/g)) {
      const t = unq(m[1]);
      if (!/^\/dev\/|^nul$|^\$null$|^&/i.test(t) && exists(t)) replaced.push(t);
    }
  }
  if (!del.length && !gitLoss.length && !pushes.length && !replaced.length) return '';
  const lines: string[] = [];
  if (del.length) lines.push(`Careful: this command deletes files (${del.join('; ')}). /undo cannot bring them back.`);
  if (gitLoss.length) {
    let u: string[] = []; try { u = uncommitted(); } catch { /* not a git folder, or git missing */ }
    const shownU = u.length ? ` git shows ${u.length} file${u.length === 1 ? '' : 's'} with work not committed: ${u.slice(0, 5).join(', ')}${u.length > 5 ? ` (and ${u.length - 5} more)` : ''}.` : '';
    lines.push(`Careful: this command throws away ${untrackedOnly ? 'files git does not track' : 'changes not committed to git'} (${gitLoss.join('; ')}). Neither git nor /undo can bring them back.${shownU}`);
  }
  if (pushes.length) lines.push(`Careful: this command overwrites or deletes history on the remote (${pushes.join('; ')}). Commits others pushed there can be lost.`);
  if (replaced.length) lines.push(`Careful: this command replaces what ${[...new Set(replaced)].slice(0, 3).join(', ')} hold${replaced.length === 1 ? 's' : ''} now. /undo cannot bring it back.`);
  return lines.join('\n') + '\nAllow it only if you asked for this.\n';
}
/** NIGHT-3ah: files with work git has not committed (modified, added, untracked), relative to the project; [] when it is
 *  not a git folder. Read-only, short time limit. */
export function gitUncommitted(root: string): string[] {
  try {
    const o = execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], { cwd: root, timeout: 3000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: commandEnv() });
    return o.split('\n').filter((l) => l.length > 3).map((l) => l.slice(3).replace(/^"(.*)"$/, '$1'));
  } catch { return []; }
}

/** NIGHT-3d: r0's own secrets (credit code, Shielded invite) stay out of the commands the model runs: their output goes
 *  to the model, and a test or `env` would print them. Everything else of the user's environment stays. */
// FIX-redci: any case, as Windows looks up environment names without case (`set r0_code=...` is R0_CODE to a command)
export const PRIVATE_ENV = /^R0_(CODE|SHIELDED_INVITE|PRIVATE_KEY.*|CREDITS?.*)$/i;
/** NIGHT-3l: commands get no keyboard and no terminal, so an editor can never be used there. With EDITOR=vi (common),
 *  `git commit` without -m opened vi and hung until the time limit, and the model got vi's screen codes. Editors are set
 *  to `false`, so git stops at once and asks for -m or -F; git never waits for a password at a terminal either. */
export const NO_INPUT_ENV: Record<string, string> = { GIT_EDITOR: 'false', GIT_SEQUENCE_EDITOR: 'false', EDITOR: 'false', VISUAL: 'false', GIT_TERMINAL_PROMPT: '0' };
// NIGHT-3n: colour codes (ESC[31m ...) went to the model as text when the user's shell sets FORCE_COLOR or git has
// color.ui = always: tokens spent on noise, and words split by codes. Commands get NO_COLOR, lose the force settings,
// and what is left of terminal codes is taken out of the output (stripTerminal).
const FORCE_COLOR_ENV = /^(FORCE_COLOR|CLICOLOR_FORCE|NO_COLOR)$/i;
export function commandEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(Object.entries(env).filter(([k]) => !PRIVATE_ENV.test(k) && !(k.toUpperCase() in NO_INPUT_ENV) && !FORCE_COLOR_ENV.test(k)));
  return { ...kept, ...NO_INPUT_ENV, NO_COLOR: '1' };
}
/** Takes terminal control codes out of command output: colours and cursor moves (CSI), titles and links (OSC), other
 *  two-byte escapes; a progress line redrawn with \r keeps its last state. Plain text is unchanged. */
export function stripTerminal(t: string): string {
  if (!t.includes('\x1b') && !t.includes('\r') && !t.includes('\x9b')) return t;
  return t
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '') // OSC: title, hyperlink
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -\/]*[@-~]/g, '') // CSI: colour, cursor, erase
    .replace(/\x1b[()*+][0-9A-Za-z]/g, '') // character set (tput sgr0 sends ESC(B)
    .replace(/\x1b[0-9=>@-Z\\-_]/g, '') // other escapes (ESC7/ESC8 save and restore the cursor)
    .replace(/\x1b/g, '')
    .split('\n').map((l) => { const i = l.replace(/\r+$/, '').lastIndexOf('\r'); return i < 0 ? l.replace(/\r+$/, '') : l.slice(i + 1); }).join('\n');
}

/** NIGHT-3u: lines a dev server or a watch mode prints once it waits for the user (models run `npm run dev`,
 *  `vitest`, `tsc -w`, which never end, and the call took the whole time limit). Only waiting-for-you signals: a plain
 *  "listening on" is left out, as test runs start servers and go on quietly. */
export const WAITING_LINE = /(waiting for file changes|watching for file changes|watch usage|press h(?: \+ enter)? to show help|press ctrl\s*\+?\s*-?c to (?:quit|stop|exit)|hit ctrl-c to stop|\blocal:\s+https?:\/\/|\bready in \d+(?:\.\d+)?\s*m?s\b|uvicorn running on|running on https?:\/\/|starting development server at|serving http on \S+ port \d+)/i;
/** NIGHT-3ac: a command that asks the user something. Commands get no keyboard, so a scaffolding tool asks, reads
 *  nothing and ends, often with exit code 0 and no files made (npx create-next-app, npx shadcn init, npm create astro),
 *  or stops at "package name: (app)" (npm init), and the model took "exit code 0" for done. Looked for in the last lines
 *  only: menus (arrow keys, "? ... ›"), yes/no questions, tools that say there is no terminal, and output that ends
 *  without a line end on a question or a "name:" field. Returns the line that shows it. */
const ASK_MENU = /(use arrow[- ]keys|\(use arrow keys\)|return to submit|press <?space>? to select|^\s*\?\s+\S.*(?:›|[?…:]\s*(?:\(.*\)\s*)?(?:- .*)?$)|[(\[](?:y\/n|yes\/no)[)\]]\s*[?:]?\s*(?:abort\.?)?$)/i;
const NO_TTY = /(no terminal is attached|not a tty|stdin is not a terminal|err_tty_init_failed|inappropriate ioctl for device)/i;
/** `failed`: the command ended with an exit code other than 0 (then a tool saying it has no terminal counts too, in
 *  the last 3 lines: a warning before work that went on is not it); `loose`: also output that ends without a line end
 *  on a question or a "name: (default)" field (only when it failed or the output draws on the terminal, so `cat` of a
 *  file ending in "?" is not taken for a question). */
export function askedQuestion(output: string, failed = false, loose = false): string | undefined {
  const text = stripTerminal(output).replace(/[ \t]+$/gm, '');
  const lines = text.split('\n').filter((l) => l.trim());
  const last = lines.slice(-12);
  for (let i = last.length - 1; i >= 0; i--) if (ASK_MENU.test(last[i]) || (failed && i >= last.length - 3 && NO_TTY.test(last[i]))) return last[i].trim();
  if (!loose || text.endsWith('\n') || !lines.length) return undefined;
  const end = lines[lines.length - 1], before = lines[lines.length - 2] ?? '';
  if (/[?:›]\s*(?:\([^)]*\))?$/.test(end)) return end.trim();
  if (/\?$/.test(before) && end.length < 120) return before.trim();
  return undefined;
}
const ASKED_NOTE = (line: string) => `the command asked "${line.length > 100 ? line.slice(0, 100) + '…' : line}" and could not get an answer: commands here have no keyboard. Whatever its exit code says, it most likely stopped there and did nothing (check before going on). Run it again with the options that answer its questions, often --yes or -y; its --help lists them`;
/** NIGHT-3u: how long output must stay quiet after such a line before the command is stopped. */
export let WAITING_QUIET_MS = 10_000;
export function setWaitingQuiet(ms: number) { WAITING_QUIET_MS = ms; }
/** NIGHT-3j: how long the output may stay open after the command itself ended. */
export const BACKGROUND_GRACE_MS = 2000;
/** NIGHT-51c: the commands running now, each with what stops it and what it started. A command runs in its own process
 *  group, so a closed terminal or a dropped SSH session (SIGHUP) ended r0 code but not the command: it went on unseen,
 *  past its time limit, and did the rest of what was allowed. r0 code stops them all when it is ended. */
const running = new Set<() => void>();
export function stopCommands(): number { const n = running.size; for (const k of [...running]) { try { k(); } catch { /* gone */ } } running.clear(); return n; }
export const runningCommands = () => running.size;
export function runShell(command: string, cwd: string, timeoutMs: number, signal?: AbortSignal): Promise<string> {
  return new Promise((ok) => {
    if (signal?.aborted) return ok('Not run: stopped by the user.');
    // NIGHT-3: its own process group (not on Windows), so a stop or the time limit ends the command and what it started
    // (a shell's children, e.g. npm -> node), not only the shell
    const group = process.platform !== 'win32';
    const c = spawn(command, { cwd, shell: true, env: commandEnv(), detached: group, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const stopAll = () => { try { if (group && c.pid) process.kill(-c.pid, 'SIGKILL'); else c.kill('SIGKILL'); } catch { try { c.kill('SIGKILL'); } catch { /* gone */ } } };
    running.add(stopAll);
    // NIGHT-3d: a failing test run puts its summary at the end, so the first MAX_OUT/3 characters and the last
    // 2*MAX_OUT/3 are kept (the start alone hid the failures of a long run from the model)
    let out = '', tail = '', dropped = 0, ended = false;
    const HEAD = MAX_OUT / 3, TAIL = MAX_OUT - HEAD;
    // NIGHT-3j: one decoder per stream, so a character split between two pieces of output is not garbled
    const dec = { out: new StringDecoder('utf8'), err: new StringDecoder('utf8') };
    const add = (t: string) => {
      if (!t) return;
      if (!tail && out.length + t.length <= HEAD) { out += t; return; }
      if (!tail) { const room = HEAD - out.length; out += t.slice(0, room); tail = t.slice(room); } else tail += t;
      if (tail.length > TAIL) { dropped += tail.length - TAIL; tail = tail.slice(-TAIL); }
    };
    let waiting: ReturnType<typeof setTimeout> | undefined, seen = '', recent = '', askedSaid = false;
    const heard = (t: string) => {
      add(t);
      recent = (recent + t).slice(-2000);
      const m = stripTerminal(recent).match(WAITING_LINE);
      if (m) seen = m[0];
      clearTimeout(waiting);
      // NIGHT-3ac: a question that waits for an answer instead of ending (stdin is empty) is stopped the same way
      const asked = !seen && askedQuestion(recent, false);
      if (asked) { waiting = setTimeout(() => { askedSaid = true; kill(ASKED_NOTE(asked)); }, WAITING_QUIET_MS); return; }
      if (seen) waiting = setTimeout(() => kill(`it printed "${seen.trim()}" and then nothing for ${WAITING_QUIET_MS / 1000} s: a server or a watch mode, which does not end by itself, so r0 code stopped it. Run tests once (vitest run, jest without --watch, tsc without -w); to try a server, start it in the background, use it and stop it in one command`), WAITING_QUIET_MS);
    };
    c.stdout!.on('data', (b: Buffer) => heard(dec.out.write(b))); c.stderr!.on('data', (b: Buffer) => heard(dec.err.write(b)));
    const kill = (why: string) => {
      if (ended) return;
      tail += `\n(${why})`;
      try { if (group && c.pid) process.kill(-c.pid, 'SIGKILL'); else c.kill('SIGKILL'); } catch { try { c.kill('SIGKILL'); } catch { /* gone */ } }
    };
    const t = setTimeout(() => kill(`stopped after ${timeoutMs / 1000} s`), timeoutMs);
    const onStop = () => kill('stopped by the user');
    signal?.addEventListener('abort', onStop, { once: true });
    let grace: ReturnType<typeof setTimeout> | undefined;
    const done = (s: string) => { if (ended) return; ended = true; running.delete(stopAll); clearTimeout(t); clearTimeout(grace); clearTimeout(waiting); signal?.removeEventListener('abort', onStop); ok(s); };
    // FIX-redci: Windows line ends (\r\n) become \n, so the model sees the same output on every system
    const result = (code: number | string | null) => {
      add(dec.out.end()); add(dec.err.end());
      // NIGHT-3ac: it ended at a question (the usual case: the prompt reads an empty input and gives up)
      const raw = out + tail;
      const asked = !askedSaid && askedQuestion(raw, code !== 0, code !== 0 || /[\x1b\x9b]/.test(raw.slice(-600)));
      if (asked) tail += `\n(${ASKED_NOTE(asked)})`;
      return stripTerminal(`exit code ${code}\n${out}${dropped ? `\n(... ${dropped} characters of output left out here ...)\n` : ''}${tail}`.replace(/\r\n/g, '\n')); };
    c.on('close', (code, sig) => done(result(code ?? sig)));
    // NIGHT-3j: `npm run dev &` or `server & echo started`: the command ends, but what it left running keeps its output
    // open, so 'close' came only at the time limit (two minutes, then a wrong "stopped after 120 s"). Now: when the
    // command has ended and its output is still open 2 s later, what it started is stopped and the model is told why.
    c.on('exit', (code, sig) => {
      if (ended) return;
      grace = setTimeout(() => {
        if (ended) return;
        tail += `\n(the command ended, but something it started was still running in the background; r0 code stopped it. A command must finish on its own: to try a server, start it, use it and stop it in one command)`;
        try { if (group && c.pid) process.kill(-c.pid, 'SIGKILL'); } catch { /* gone */ }
        c.stdout?.destroy(); c.stderr?.destroy();
        done(result(code ?? sig));
      }, BACKGROUND_GRACE_MS);
    });
    c.on('error', (e) => done(`could not start: ${e.message}`));
  });
}

/** NIGHT-3c: a line range of a file of any size. The file is read in 1 MB pieces only up to the last line asked for
 *  (a range deep in a big log used to come back empty, as only the first 200,000 characters were read); at most
 *  MAX_READ characters are returned, and a range past the end says how many lines the file has. */
/** NIGHT-3r: a file read without a line range that is cut: at the end of the last whole line, saying which lines came
 *  and from which line to go on (the model had only "ask for a line range" and guessed, often reading it all again). */
/** NIGHT-3s: a comment line that stands for code left out ("// ... rest of the code unchanged", "# existing code here",
 *  "<!-- ... -->"), as models write when they replace a whole file but mean only a part. Returned when the old text did
 *  not have that line; written, it would have deleted the rest of the file. */
const COMMENT = /^\s*(?:\/\/+|#+|\/\*+|\*|<!--|--|;+|%|\{\/\*)\s?(.*?)\s*(?:\*\/\}?|-->)?\s*$/;
const ABOUT = /\b(rest|remaining|existing|other|previous|original|unchanged|same|code|omitted|methods?|functions?|imports?|content|lines|implementation|logic|tests?|styles?|properties|fields)\b/i;
export function placeholderLine(after: string, before: string): string | undefined {
  const had = new Set(before.split(/\r?\n/).map((l) => l.trim()));
  for (const line of after.split(/\r?\n/)) {
    if (line.length > 160 || had.has(line.trim())) continue;
    const m = COMMENT.exec(line); if (!m) continue;
    const body = m[1].trim();
    const dots = /^(\.{3}|…)$/.test(body) || ((/^(\.{3}|…)/.test(body) || /(\.{3}|…)$/.test(body)) && ABOUT.test(body));
    const said = /\b(unchanged|omitted|as before|remains? the same|stays? the same|goes here|left out)\s*[.)]?$/i.test(body) && ABOUT.test(body.replace(/\b(unchanged|same)\b/gi, '')) ;
    if (dots || said) return line;
  }
  return undefined;
}

export function cutWhole(text: string, size: number): string {
  const nl = text.lastIndexOf('\n');
  if (nl < 0) return `${text}\n(cut: the first ${text.length} characters of a ${size}-byte file that is one long line here, minified or data; search it, or read it with a tool through run_command)`;
  const shown = text.slice(0, nl), lines = shown.split('\n').length;
  return `${shown}\n(cut: lines 1-${lines} of a ${size}-byte file; read on with start_line ${lines + 1}, or search for what you need)`;
}

/** NIGHT-3ab: UTF-16 text (with a byte order mark, or without one when nearly every other byte is zero), decoded; else undefined. */
export function utf16Text(b: Buffer): string | undefined {
  const n = b.length - (b.length % 2);
  if (n >= 2 && b[0] === 0xff && b[1] === 0xfe) return b.subarray(2, n).toString('utf16le');
  if (n >= 2 && b[0] === 0xfe && b[1] === 0xff) { const c = Buffer.from(b.subarray(2, n)); c.swap16(); return c.toString('utf16le'); }
  const m = Math.min(n, 4096); if (m < 4) return undefined;
  let oddZero = 0, evenZero = 0;
  for (let i = 0; i < m; i += 2) { if (b[i] === 0) evenZero++; if (b[i + 1] === 0) oddZero++; }
  const half = m / 2;
  if (oddZero / half > 0.9 && evenZero / half < 0.05) return b.subarray(0, n).toString('utf16le');
  return undefined;
}
const KINDS: [RegExp | ((b: Buffer) => boolean), string][] = [
  [(b) => b[0] === 0x89 && b.subarray(1, 4).toString('latin1') === 'PNG', 'a PNG image'],
  [(b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, 'a JPEG image'],
  [/^GIF8/, 'a GIF image'], [/^RIFF....WEBP/s, 'a WebP image'], [/^%PDF-/, 'a PDF document'], [/^PK\x03\x04/, 'a ZIP archive (also .docx, .xlsx, .jar)'],
  [(b) => b[0] === 0x1f && b[1] === 0x8b, 'a gzip archive'], [/^\x7fELF/, 'a Linux program'], [/^MZ/, 'a Windows program'], [/^SQLite format 3\0/, 'an SQLite database'],
  [/^\0asm/, 'a WebAssembly module'], [/^(\xcf\xfa\xed\xfe|\xca\xfe\xba\xbe)/, 'a macOS program or Java class'], [/^ID3|^\xff\xfb/, 'an MP3 file'], [/^....ftyp/s, 'an MP4/MOV video or HEIC photo'],
];
/** NIGHT-3ab: what a binary file is (from its first bytes) and how big, instead of "(binary file, not shown)". */
export function binaryText(rel: string, head: Buffer, size: number): string {
  const s = head.subarray(0, 16).toString('latin1');
  const kind = KINDS.find(([k]) => typeof k === 'function' ? k(head) : k.test(s))?.[1] ?? 'a binary file';
  const kb = size < 1024 ? `${size} bytes` : size < 1024 * 1024 ? `${Math.round(size / 1024)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;
  return `${rel} is ${kind} (${kb}), not text: r0 code reads text files only. Nothing was read.`;
}
export function readLines(f: string, a: number, b: number): string {
  // NIGHT-3w: a range given the wrong way round said "the file has 3 lines" of a longer file (reading stopped at end_line)
  if (b < a) return `(start_line ${a} is after end_line ${b}, so nothing was read; ask for lines ${b}-${a})`;
  const fd = fs.openSync(f, 'r'), buf = Buffer.alloc(1 << 20), out: string[] = [];
  let n = 0, size = 0, rest = Buffer.alloc(0), pos = 0, cut = false, skipLine = false;
  const take = (line: Buffer) => {
    n++;
    if (n < a || n > b || cut) return;
    const l = `${n}: ${line.toString('utf8').replace(/\r$/, '')}`;
    if (size + l.length > MAX_READ) { cut = true; return; }
    out.push(l); size += l.length + 1;
  };
  try {
    for (;;) {
      const got = fs.readSync(fd, buf, 0, buf.length, pos); if (!got) break; pos += got;
      let chunk = Buffer.concat([rest, buf.subarray(0, got)]), i: number;
      if (chunk.includes(0)) return '(binary file, not shown)';
      while ((i = chunk.indexOf(10)) >= 0 && n < b && !cut) { if (skipLine) skipLine = false; else take(chunk.subarray(0, i)); chunk = chunk.subarray(i + 1); }
      if (skipLine) chunk = chunk.subarray(chunk.length); // still inside the over-long line
      rest = Buffer.from(chunk);
      if (n >= b || cut) break;
      if (rest.length > MAX_READ * 4) { if (n + 1 >= a) return [...out, `(line ${n + 1} is longer than ${MAX_READ * 4} bytes, not shown; ask from line ${n + 2} for the rest)`].join('\n'); rest = Buffer.alloc(0); n++; skipLine = true; }
    }
    if (n < b && !cut && rest.length && !skipLine) take(rest); // last line without a newline
  } finally { fs.closeSync(fd); }
  if (cut) out.push(`(cut at ${MAX_READ} characters: ask for a shorter range from line ${a + out.length})`);
  if (!out.length) return `(the file has ${n} line${n === 1 ? '' : 's'}; nothing in lines ${a}-${b === Infinity ? 'end' : b})`;
  return out.join('\n');
}

/** NIGHT-3v: edit distance for short names (file names), two swapped letters counting as one; 9 when the lengths differ by more than 3. */
export function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 3) return 9;
  let prev2: number[] = [], prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], prev2[j - 2] + 1); // swapped letters
    }
    prev2 = prev; prev = cur;
  }
  return prev[b.length];
}

/** NIGHT-3x: a search hit in a long line (minified code, JSON, lock files) was its first 200 characters, so
 *  the match itself was often cut off. Now the part around the match, with the column, and "…" where text is left out. */
export function around(line: string, at: number, len: number, width = 200): string {
  if (line.length <= width) return line;
  const start = Math.max(0, Math.min(at - 60, line.length - width)), end = Math.min(line.length, start + Math.max(width, len + 60));
  return `${start ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''} (column ${at + 1} of ${line.length})`;
}
