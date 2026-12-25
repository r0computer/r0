// r0 code: MCP servers over stdio (JSON-RPC 2.0, one message per line). A server runs as a program on this computer
// with the user's rights. It gets only a few plain variables from the environment (BASE_ENV: PATH, HOME, LANG, the temp
// folder, and on Windows what programs there need to start), plus what the user lists for it (/mcp add NAME KEY=VALUE
// COMMAND ...), so keys in the environment do not reach it by accident. Every call of one of its tools needs a yes. What a tool returns
// goes to the model.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Ask } from './tools.ts';

export interface ServerSpec { command: string; args?: string[]; env?: Record<string, string> }

/** NIGHT-3f: the variables every server gets. On Windows npx and node do not start without SystemRoot, APPDATA and the
 *  like, so the old PATH/HOME/LANG list made every npx server fail there. */
export function baseEnvNames(win = process.platform === 'win32'): string[] {
  return win ? ['PATH', 'PATHEXT', 'SystemRoot', 'windir', 'ComSpec', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'LANG']
    : ['PATH', 'HOME', 'LANG', 'TMPDIR'];
}

/** NIGHT-3f: "/mcp add NAME [KEY=VALUE ...] COMMAND [ARGS...]": leading KEY=VALUE words are variables for that server
 *  (KEY=$NAME copies NAME from r0 code's own environment, so a token need not be typed). r0's own secrets are refused. */
export function parseAdd(words: string[], env: NodeJS.ProcessEnv = process.env): { spec?: ServerSpec; error?: string } {
  const vars: Record<string, string> = {}; let i = 0;
  for (; i < words.length; i++) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(words[i]); if (!m) break;
    if (/^R0_(CODE|SHIELDED_INVITE|PRIVATE_KEY.*|CREDITS?.*)$/i.test(m[1]) || /^\$R0_(CODE|SHIELDED_INVITE|PRIVATE_KEY|CREDIT)/i.test(m[2])) return { error: `${m[1]}: r0 code does not hand its own credit code, invite or keys to an MCP server.` };
    if (m[2].startsWith('$')) { const v = env[m[2].slice(1)]; if (v === undefined) return { error: `${m[1]}=${m[2]}: ${m[2].slice(1)} is not set in the environment r0 code was started with.` }; vars[m[1]] = v; }
    else vars[m[1]] = m[2];
  }
  if (i >= words.length) return { error: 'No program given. Use: /mcp add NAME [KEY=VALUE ...] COMMAND [ARGS...]' };
  return { spec: { command: words[i], args: words.slice(i + 1), ...(Object.keys(vars).length ? { env: vars } : {}) } };
}

/** NIGHT-3f: on Windows npx, npm and most installed tools are .cmd files, which Node starts only through cmd.exe. The
 *  program is looked up on PATH with PATHEXT first, as Windows does, so a missing one is named (cmd.exe would only
 *  answer "exit code 1"); undefined when it is not found. */
function winCommand(command: string, args: string[]): { file: string; args: string[]; verbatim: boolean } | undefined {
  if (process.platform !== 'win32') return { file: command, args, verbatim: false };
  const exts = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const tries = (base: string) => (path.extname(base) ? [base, ...exts.map((e) => base + e)] : exts.map((e) => base + e));
  const dirs = /[\\/]/.test(command) ? [''] : [process.cwd(), ...(process.env.PATH || '').split(';').filter(Boolean)];
  let found: string | undefined;
  for (const d of dirs) { for (const f of tries(d ? path.join(d, command) : command)) { try { if (fs.statSync(f).isFile()) { found = f; break; } } catch { /* next */ } } if (found) break; }
  if (!found) return undefined;
  if (/\.(exe|com)$/i.test(found)) return { file: found, args, verbatim: false };
  const quote = (a: string) => (/^[A-Za-z0-9_\-.:\\/@=+,]+$/.test(a) ? a : `"${a.replace(/"/g, '""')}"`);
  return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${[found, ...args].map(quote).join(' ')}"`], verbatim: true };
}

/** What adding this server means, said plainly before it is started. */
export function mcpNotice(name: string, s: ServerSpec): string {
  return [
    `MCP server "${name}" runs this program on your computer: ${[s.command, ...(s.args ?? [])].join(' ')}`,
    'It runs with your user rights: it can read and change whatever your user account can, and use the network, whatever r0 code allows.',
    `It gets these environment variables: ${baseEnvNames().join(', ')}${s.env && Object.keys(s.env).length ? ', and from you ' + Object.keys(s.env).join(', ') + ' (values not shown)' : ''}. Not your other ones.`,
    'r0 code asks you before each call of its tools. What the tool sends back goes to the model inside the encrypted request.',
  ].join('\n');
}

/** One message from a server may be at most this long (a server that never ends a line would fill the memory). */
const MAX_LINE = 8_000_000;

class Server {
  private p?: ChildProcess; private buf = ''; private id = 0; private err = ''; private how = ''; private noStart = false; exited = false;
  private wait = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
  tools: { name: string; description?: string; inputSchema?: Record<string, unknown> }[] = [];
  constructor(readonly name: string, readonly spec: ServerSpec, readonly timeoutMs = 30_000) {}
  async start(): Promise<void> {
    const env: Record<string, string> = {};
    for (const k of baseEnvNames()) if (process.env[k]) env[k] = process.env[k]!;
    Object.assign(env, this.spec.env ?? {});
    const c = winCommand(this.spec.command, this.spec.args ?? []);
    if (!c) { this.noStart = true; throw new Error(this.notFound()); }
    // NIGHT-3f: what the server writes to stderr is kept (last 2,000 characters) to say why it did not start or stopped;
    // it used to be thrown away, so a missing argument or a crash read only "stopped"
    this.p = spawn(c.file, c.args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: c.verbatim });
    this.p.stderr!.on('data', (b: Buffer) => { this.err = (this.err + b.toString('utf8')).slice(-2000); });
    this.p.stdin!.on('error', () => { /* the server is gone; its exit says why */ });
    const fail = (e: Error) => { for (const w of this.wait.values()) w.no(e); this.wait.clear(); };
    this.p.on('error', (e: NodeJS.ErrnoException) => { this.noStart = true; fail(new Error(e.code === 'ENOENT'
      ? this.notFound()
      : `could not run "${this.spec.command}": ${e.message}`)); });
    this.p.on('exit', (code, sig) => {
      this.exited = true;
      // give stderr a moment to arrive: it often comes after the exit event
      this.how = sig ? `signal ${sig}` : `exit code ${code}`;
      setTimeout(() => fail(new Error(`MCP server ${this.name} stopped (${this.how})`)), 50);
    });
    this.p.stdout!.on('data', (b: Buffer) => {
      this.buf += b.toString('utf8');
      if (this.buf.length > MAX_LINE && this.buf.indexOf('\n') < 0) { this.buf = ''; for (const w of this.wait.values()) w.no(new Error(`MCP server ${this.name} sent a message over ${MAX_LINE / 1_000_000} MB`)); this.wait.clear(); return; }
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        let m: any; try { m = JSON.parse(line); } catch { continue; }
        // NIGHT-3f: a request from the server (ping, roots/list, sampling) gets an answer, so a server that waits for one
        // does not hang: ping is answered, everything else is refused as not offered
        if (typeof m?.method === 'string' && m.id !== undefined && m.id !== null) {
          this.send(m.method === 'ping' ? { jsonrpc: '2.0', id: m.id, result: {} } : { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `r0 code does not offer ${String(m.method).slice(0, 60)}` } });
          continue;
        }
        const w = typeof m?.id === 'number' ? this.wait.get(m.id) : undefined;
        if (!w) continue; // notifications from the server are not used
        this.wait.delete(m.id);
        if (m.error) w.no(new Error(String(m.error.message ?? 'MCP error').slice(0, 300))); else w.ok(m.result);
      }
    });
    await this.req('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'r0-code', version: '0.2.12' } });
    this.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const r = await this.req('tools/list', {});
    this.tools = (Array.isArray(r?.tools) ? r.tools : []).filter((t: any) => typeof t?.name === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(t.name)).slice(0, 64);
  }
  private send(m: unknown) { if (!this.exited && this.p?.stdin?.writable) this.p.stdin.write(JSON.stringify(m) + '\n'); }
  /** The last lines the server wrote to stderr, as a plain note (control characters taken out). */
  private notFound(): string {
    return `the program "${this.spec.command}" was not found. Is it installed, and on your PATH (${process.platform === 'win32' ? 'where' : 'which'} ${this.spec.command})?`;
  }
  said(): string {
    if (this.noStart) return '';
    const t = this.err.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim();
    return t ? `. It said:\n${t.split('\n').slice(-8).map((l) => '  ' + l.slice(0, 200)).join('\n')}` : '. It wrote nothing on stderr.';
  }
  req(method: string, params: unknown): Promise<any> {
    const id = ++this.id;
    return new Promise((ok, no) => {
      if (this.exited) return no(new Error(`MCP server ${this.name} has stopped (${this.how}); /mcp list shows why, /mcp add starts it again`));
      const t = setTimeout(() => { this.wait.delete(id); no(new Error(`MCP server ${this.name} did not answer ${method} in ${this.timeoutMs / 1000} s`)); }, this.timeoutMs);
      this.wait.set(id, { ok: (v) => { clearTimeout(t); ok(v); }, no: (e) => { clearTimeout(t); no(e); } });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }
  stop() { this.p?.kill(); }
}

/** The arguments as the user approves them: all of them, or a plain note that some are not shown. */
function shownArgs(args: unknown): string {
  const j = JSON.stringify(args ?? {}, null, 2) ?? '{}';
  return j.length <= 4000 ? j : `${j.slice(0, 4000)}\n(${j.length - 4000} more characters not shown here; they are sent too)`;
}

export class McpHub {
  servers = new Map<string, Server>();
  async add(name: string, spec: ServerSpec, timeoutMs?: number): Promise<string[]> {
    if (!/^[A-Za-z0-9_-]{1,24}$/.test(name)) throw new Error('a server name is letters, digits, _ or -');
    this.servers.get(name)?.stop();
    const s = new Server(name, spec, timeoutMs);
    // NIGHT-3f: a server that did not start is stopped (one that hung kept running) and its own words are shown;
    // they go to the user only, not to the model
    try { await s.start(); } catch (e) { s.stop(); await new Promise((r) => setTimeout(r, 60)); throw new Error(`${(e as Error).message}${s.said()}`); }
    this.servers.set(name, s);
    return s.tools.map((t) => t.name);
  }
  /** NIGHT-3f: each server with its tools, or that it stopped and its last words */
  list(): string {
    return [...this.servers.values()].map((s) => (s.exited ? `${s.name}: stopped${s.said()}` : `${s.name}: ${s.tools.map((x) => x.name).join(', ') || '(no tools)'}`)).join('\n');
  }
  remove(name: string) { this.servers.get(name)?.stop(); this.servers.delete(name); }
  stopAll() { for (const s of this.servers.values()) s.stop(); }
  tools() {
    return [...this.servers.values()].filter((s) => !s.exited).flatMap((s) => s.tools.map((t) => ({ type: 'function' as const, function: { name: `mcp__${s.name}__${t.name}`, description: `[MCP server ${s.name}] ${String(t.description ?? '').slice(0, 500)}`, parameters: (t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} }) as Record<string, unknown> } })));
  }
  async call(full: string, args: unknown, ask: Ask): Promise<string> {
    // Names may hold "__" themselves, so the exact full name decides; two servers giving the same full name are refused.
    const hits = [...this.servers.values()].flatMap((s) => s.tools.filter((t) => `mcp__${s.name}__${t.name}` === full).map((t) => ({ s, tool: t.name })));
    if (hits.length !== 1) return hits.length ? `Error: ${full} names more than one MCP tool; rename one server (/mcp remove, /mcp add)` : `Error: no tool called ${full} on any MCP server`;
    const { s, tool } = hits[0], server = s.name;
    if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args))) return 'Error: the arguments of an MCP tool must be a JSON object.';
    if (!(await ask({ kind: 'mcp', title: `Call ${tool} on MCP server ${server}?`, detail: shownArgs(args) }))) return 'The user did not allow this call.';
    const r = await s.req('tools/call', { name: tool, arguments: args ?? {} });
    const text = (Array.isArray(r?.content) ? r.content : []).map((c: any) => (c?.type === 'text' ? String(c.text) : `[${c?.type ?? 'content'} not shown]`)).join('\n');
    return (r?.isError ? 'The tool reported an error: ' : '') + (text || '(no text)');
  }
}
