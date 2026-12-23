// r0 code: the terminal interface. Early version: plain lines, no full-screen interface. Nothing is sent anywhere
// except to r0 (through @r0computer/sdk: enclave check, encryption on this computer, the OHTTP relay) and to MCP servers
// the user adds. No telemetry, no share links, no automatic updates.
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { Workspace, runShell, type Ask } from './tools.ts';
import { Agent, type ModelClient } from './agent.ts';
import { McpHub, mcpNotice } from './mcp.ts';
import { CODING_MODELS, DEFAULT_MODEL, isShielded, SHIELDED_WARNING } from './r0client.ts';

export const VERSION = '0.1.2';
const tty = process.stdout.isTTY;
const col = (c: number, s: string) => (tty ? `\x1b[${c}m${s}\x1b[0m` : s);
const red = (s: string) => col(31, s), green = (s: string) => col(32, s), dim = (s: string) => col(2, s), bold = (s: string) => col(1, s), yellow = (s: string) => col(33, s);

/** Text from the model, files, commands or tools, made safe to print: terminal control characters (which could move
 * the cursor, clear a line or recolour it, so a prompt shows a different command than the one that runs) and
 * direction-changing Unicode marks are shown as visible codes. Newlines and tabs stay (Windows line ends in a diff
 * read as plain line ends; in a command every \r is shown). */
export function shown(s: string, exact = false): string {
  // A command is shown with every \r it has.
  return (exact ? String(s) : String(s).replace(/\r\n/g, '\n')).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, (c) => {
    const n = c.charCodeAt(0);
    return n < 0x100 ? `\\x${n.toString(16).padStart(2, '0')}` : `\\u${n.toString(16).padStart(4, '0')}`;
  });
}

export const HELP = `Type what you want done in this folder. r0 code asks before every file change and every command.
  /plan          plan mode: the model may only read, then proposes a plan
  /act           act mode (default): changes and commands, each after your yes
  /undo          put back the files of the last change (commands cannot be undone)
  /format        run this project's formatter on the files changed in this session (asks first)
  /model [id]    show or pick the model (Verified models that passed a live tool test; Shielded ones with an invite)
  /mcp add NAME COMMAND [ARGS...]   start an MCP server (says what it can see first)
  /mcp list | /mcp remove NAME
  /status        enclave check, model, credits used
  /clear         start a new conversation (files are not touched)
  /quit          leave`;

/** The project's formatter, by the files it has: [command, why], or undefined. */
export function findFormatter(root: string): { cmd: (files: string[]) => string; name: string } | undefined {
  const has = (f: string) => fs.existsSync(path.join(root, f));
  const q = (fs: string[]) => fs.map((f) => `'${f.replace(/'/g, `'\\''`)}'`).join(' ');
  if (has('node_modules/.bin/prettier')) return { name: 'prettier (from this project)', cmd: (f) => `node_modules/.bin/prettier --write ${q(f)}` };
  if (has('node_modules/.bin/biome')) return { name: 'biome (from this project)', cmd: (f) => `node_modules/.bin/biome format --write ${q(f)}` };
  if (has('go.mod')) return { name: 'gofmt', cmd: (f) => `gofmt -w ${q(f.filter((x) => x.endsWith('.go')))}` };
  if (has('Cargo.toml')) return { name: 'cargo fmt', cmd: () => 'cargo fmt' };
  if (has('pyproject.toml') || has('ruff.toml')) return { name: 'ruff format', cmd: (f) => `ruff format ${q(f.filter((x) => x.endsWith('.py')))}` };
  return undefined;
}

export interface CliOptions { root: string; client: ModelClient; model?: string; plan?: boolean; input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream; banner?: string;
  /** S1-dev: Shielded models this invite may use (with tools); empty without R0_SHIELDED_INVITE */ shielded?: string[] }

export async function runCli(o: CliOptions): Promise<void> {
  const out = o.output ?? process.stdout;
  const say = (s = '') => out.write(s + '\n');
  const rl = readline.createInterface({ input: o.input ?? process.stdin, output: out, terminal: !!(out as any).isTTY });
  const lines: string[] = []; let waiting: ((l: string | null) => void) | undefined; let closed = false;
  rl.on('line', (l) => { if (waiting) { const w = waiting; waiting = undefined; w(l); } else lines.push(l); });
  rl.on('close', () => { closed = true; waiting?.(null); });
  const next = (prompt: string): Promise<string | null> => { out.write(prompt); if (lines.length) return Promise.resolve(lines.shift()!); if (closed) return Promise.resolve(null); return new Promise((ok) => (waiting = ok)); };

  const ask: Ask = async (q) => {
    say('');
    say(bold(yellow(shown(q.title))));
    if (q.kind === 'write') say(shown(q.detail).split('\n').map((l) => (l.startsWith('+') && !l.startsWith('+++') ? green(l) : l.startsWith('-') && !l.startsWith('---') ? red(l) : l.startsWith('@@') ? dim(l) : l)).join('\n'));
    else say(shown(q.detail, q.kind === 'command'));
    const a = (await next(bold('Allow? [y/N] '))) ?? '';
    return /^(y|yes)$/i.test(a.trim());
  };
  const ws = new Workspace(o.root, ask);
  const mcp = new McpHub();
  const agent = new Agent(ws, o.client, o.model ?? DEFAULT_MODEL, mcp);
  if (o.plan) agent.mode = 'plan';
  const shieldedOk = o.shielded ?? [];
  let consented = false;
  /** S1-dev: before the first Shielded request, say plainly what the provider sees, and ask */
  const consent = async (): Promise<boolean> => {
    if (consented || !isShielded(agent.model)) return true;
    say(''); say(yellow(SHIELDED_WARNING));
    const a = (await next(bold(`Send to ${agent.model}? [y/N] `))) ?? '';
    consented = /^(y|yes)$/i.test(a.trim());
    if (!consented) say('Nothing was sent. /model picks a Verified model.');
    return consented;
  };
  const status = () => isShielded(agent.model) ? `${yellow("Shielded: the model's provider reads this")} · ${agent.model} · ${agent.calls} request${agent.calls === 1 ? '' : 's'} · ${agent.mode} mode` : `${agent.verification ? (agent.verification.state === 'verified' ? green(`enclave verified (${agent.verification.provider})`) : yellow(`enclave ${agent.verification.state === 'degraded' ? 'partly verified' : agent.verification.state} (${agent.verification.provider})`)) : dim('enclave not checked yet')} · ${agent.model} · ${agent.spent} credit${agent.spent === 1 ? '' : 's'} · ${agent.calls} request${agent.calls === 1 ? '' : 's'} · ${agent.mode} mode`;

  say(o.banner ?? `${bold('r0 code')} ${VERSION} (early) in ${ws.root}`);
  say(dim(isShielded(agent.model) ? "Shielded model: its provider reads what is sent (you are asked once before the first request). /help for commands." : 'Verified model: each request is checked against the enclave and encrypted on this computer. /help for commands.'));
  let ctrl: AbortController | undefined;
  const onSig = () => { if (ctrl) { ctrl.abort(); say(dim('\n(stopping)')); } else { say(''); rl.close(); } };
  process.on('SIGINT', onSig);
  try {
    for (;;) {
      const line = await next(`\n${agent.mode === 'plan' ? 'plan' : 'r0'}> `);
      if (line === null) break;
      const t = line.trim();
      if (!t) continue;
      if (t.startsWith('/')) {
        const [cmd, ...rest] = t.split(/\s+/);
        if (cmd === '/quit' || cmd === '/exit') break;
        else if (cmd === '/help') say(HELP);
        else if (cmd === '/plan') { agent.mode = 'plan'; say('Plan mode: the model may only read and will propose a plan.'); }
        else if (cmd === '/act') { agent.mode = 'act'; say('Act mode: changes and commands, each after your yes.'); }
        else if (cmd === '/undo') say(ws.undo());
        else if (cmd === '/status') say(status());
        else if (cmd === '/clear') { agent.messages = []; say('New conversation.'); }
        else if (cmd === '/model') {
          if (!rest[0]) { say(`Model: ${agent.model}\nVerified (checked in hardware, encrypted on this computer):\n` + CODING_MODELS.map((m) => '  ' + m).join('\n') + (shieldedOk.length ? `\nShielded (the model's provider reads what is sent; your invite):\n` + shieldedOk.map((m) => '  ' + m).join('\n') : '')); continue; }
          if (!CODING_MODELS.includes(rest[0]) && !shieldedOk.includes(rest[0])) { say(`Not offered: ${rest[0]}. ${isShielded(rest[0]) ? 'Shielded models need an invite code in R0_SHIELDED_INVITE and must take tools' : 'r0 code offers only Verified models that passed a live tool test'} (/model lists them).`); continue; }
          agent.model = rest[0]; say(`Model: ${agent.model}`);
          if (isShielded(agent.model)) say(yellow("Shielded: the model's provider reads this. You are asked before the first request."));
        } else if (cmd === '/format') {
          const f = findFormatter(ws.root);
          const files = [...new Set(ws.history.flatMap((h) => h.files.map((x) => ws.rel(x.file))))].filter((x) => fs.existsSync(path.join(ws.root, x)));
          if (!f) { say('No formatter found in this project (prettier, biome, gofmt, cargo fmt, ruff).'); continue; }
          if (!files.length) { say('No files changed in this session.'); continue; }
          const c = f.cmd(files);
          if (await ask({ kind: 'command', title: `Format ${files.length} file${files.length === 1 ? '' : 's'} with ${f.name}?`, detail: c })) say(await runShell(c, ws.root, 120_000));
        } else if (cmd === '/mcp') {
          const [sub, name, command, ...args] = rest;
          if (sub === 'list') say(mcp.servers.size ? shown([...mcp.servers.values()].map((s) => `${s.name}: ${s.tools.map((x) => x.name).join(', ') || '(no tools)'}`).join('\n')) : 'No MCP servers.');
          else if (sub === 'remove' && name) { mcp.remove(name); say(`Removed ${name}.`); }
          else if (sub === 'add' && name && command) {
            say(mcpNotice(name, { command, args }));
            if (!(await ask({ kind: 'mcp', title: `Start MCP server ${name}?`, detail: '' }))) { say('Not started.'); continue; }
            try { const tools = await mcp.add(name, { command, args }); say(`${name}: ${tools.length} tool${tools.length === 1 ? '' : 's'} (${tools.join(', ') || 'none'}). Each call asks you first.`); }
            catch (e) { say(red(`Could not start ${name}: ${(e as Error).message}`)); }
          } else say('Use: /mcp add NAME COMMAND [ARGS...], /mcp list, /mcp remove NAME');
        } else say(`Unknown command ${cmd}. /help lists them.`);
        continue;
      }
      if (!(await consent())) continue;
      ctrl = new AbortController();
      try {
        await agent.turn(t, (e) => {
          if (e.type === 'text') say('\n' + shown(e.text));
          else if (e.type === 'tool') say(dim(shown(`· ${e.name} ${e.args.length > 120 ? e.args.slice(0, 120) + '…' : e.args} -> ${e.result.split('\n')[0].slice(0, 120)}`)));
          else if (e.type === 'stop') say(yellow(shown(e.reason)));
        }, ctrl.signal);
      } catch (e) {
        say(red(ctrl.signal.aborted ? 'Stopped.' : `Not sent or not answered: ${(e as Error).message}`));
      } finally { ctrl = undefined; }
      say(dim(status()));
    }
  } finally {
    process.off('SIGINT', onSig);
    mcp.stopAll(); rl.close();
  }
}
