// r0 code: MCP servers over stdio (JSON-RPC 2.0, one message per line). A server runs as a program on this computer
// with the user's rights. It gets only PATH, HOME and LANG from the environment, plus what the user lists for it, so
// keys in the environment do not reach it by accident. Every call of one of its tools needs a yes. What a tool returns
// goes to the model.
import { spawn, type ChildProcess } from 'node:child_process';
import type { Ask } from './tools.ts';

export interface ServerSpec { command: string; args?: string[]; env?: Record<string, string> }

/** What adding this server means, said plainly before it is started. */
export function mcpNotice(name: string, s: ServerSpec): string {
  return [
    `MCP server "${name}" runs this program on your computer: ${[s.command, ...(s.args ?? [])].join(' ')}`,
    'It runs with your user rights: it can read and change whatever your user account can, and use the network, whatever r0 code allows.',
    `It gets these environment variables: PATH, HOME, LANG${s.env && Object.keys(s.env).length ? ', ' + Object.keys(s.env).join(', ') : ''}. Not your other ones.`,
    'r0 code asks you before each call of its tools. What the tool sends back goes to the model inside the encrypted request.',
  ].join('\n');
}

/** One message from a server may be at most this long (a server that never ends a line would fill the memory). */
const MAX_LINE = 8_000_000;

class Server {
  private p?: ChildProcess; private buf = ''; private id = 0;
  private wait = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
  tools: { name: string; description?: string; inputSchema?: Record<string, unknown> }[] = [];
  constructor(readonly name: string, readonly spec: ServerSpec, readonly timeoutMs = 30_000) {}
  async start(): Promise<void> {
    const env: Record<string, string> = {};
    for (const k of ['PATH', 'HOME', 'LANG']) if (process.env[k]) env[k] = process.env[k]!;
    Object.assign(env, this.spec.env ?? {});
    this.p = spawn(this.spec.command, this.spec.args ?? [], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    this.p.on('error', (e) => { for (const w of this.wait.values()) w.no(e); this.wait.clear(); });
    this.p.on('exit', () => { for (const w of this.wait.values()) w.no(new Error(`MCP server ${this.name} stopped`)); this.wait.clear(); });
    this.p.stdout!.on('data', (b: Buffer) => {
      this.buf += b.toString('utf8');
      if (this.buf.length > MAX_LINE && this.buf.indexOf('\n') < 0) { this.buf = ''; for (const w of this.wait.values()) w.no(new Error(`MCP server ${this.name} sent a message over ${MAX_LINE / 1_000_000} MB`)); this.wait.clear(); return; }
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        let m: any; try { m = JSON.parse(line); } catch { continue; }
        const w = typeof m?.id === 'number' ? this.wait.get(m.id) : undefined;
        if (!w) continue; // notifications and requests from the server are not used
        this.wait.delete(m.id);
        if (m.error) w.no(new Error(String(m.error.message ?? 'MCP error').slice(0, 300))); else w.ok(m.result);
      }
    });
    await this.req('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'r0-code', version: '0.2.10' } });
    this.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const r = await this.req('tools/list', {});
    this.tools = (Array.isArray(r?.tools) ? r.tools : []).filter((t: any) => typeof t?.name === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(t.name)).slice(0, 64);
  }
  private send(m: unknown) { this.p?.stdin?.write(JSON.stringify(m) + '\n'); }
  req(method: string, params: unknown): Promise<any> {
    const id = ++this.id;
    return new Promise((ok, no) => {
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
    await s.start();
    this.servers.set(name, s);
    return s.tools.map((t) => t.name);
  }
  remove(name: string) { this.servers.get(name)?.stop(); this.servers.delete(name); }
  stopAll() { for (const s of this.servers.values()) s.stop(); }
  tools() {
    return [...this.servers.values()].flatMap((s) => s.tools.map((t) => ({ type: 'function' as const, function: { name: `mcp__${s.name}__${t.name}`, description: `[MCP server ${s.name}] ${String(t.description ?? '').slice(0, 500)}`, parameters: (t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} }) as Record<string, unknown> } })));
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
