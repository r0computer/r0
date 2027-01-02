// r0 code: the terminal interface. Early version: plain lines, no full-screen interface. Nothing is sent anywhere
// except to r0 (through @r0computer/sdk: enclave check, encryption on this computer, the OHTTP relay) and to MCP servers
// the user adds. No telemetry, no share links, no automatic updates.
import readline from 'node:readline';
import { PasteInput, unpaste, PASTE_ON, PASTE_OFF } from './paste.js';
import fs from 'node:fs';
import path from 'node:path';
import { isContextError, contextErrorText } from './fit.ts';
import { Workspace, runShell, stopCommands, homeShort, broadFolder, BROAD_NOTE, type Ask } from './tools.ts';
export { homeShort };
import { Agent, type ModelClient } from './agent.ts';
import { McpHub, mcpNotice, parseAdd } from './mcp.ts';
import { CODING_MODELS, DEFAULT_MODEL, isShielded, SHIELDED_WARNING, type VerifyResult } from './r0client.ts';
import { proofLines, proofFile, localTime, type FullCheck } from './proof.ts';
import { printable } from './visible.ts';

export const VERSION = '0.2.21';
/** NIGHT-49c: what this terminal may be sent. Colours only on a terminal without NO_COLOR (any non-empty value, as
 *  no-color.org says); a line is cleared in place only on a terminal that is not TERM=dumb (Emacs shell, many speech
 *  set-ups): there the clear code was printed as text, and NO_COLOR or TERM=dumb did not stop the colour codes. */
export function termCaps(env: NodeJS.ProcessEnv = process.env, isTTY = !!process.stdout.isTTY): { color: boolean; erase: boolean } {
  const dumb = isTTY && /^dumb$/i.test(env.TERM ?? '');
  return { color: isTTY && !dumb && !env.NO_COLOR, erase: isTTY && !dumb };
}
const caps = termCaps();
const tty = caps.erase;
/** NIGHT-52c: a reset inside (a coloured word in a faint line) opens the outer style again, so the rest of the line keeps it. */
export const paint = (on: boolean) => (c: number, s: string) => (on ? `\x1b[${c}m${s.replaceAll('\x1b[0m', `\x1b[0m\x1b[${c}m`)}\x1b[0m` : s);
const col = paint(caps.color);
const red = (s: string) => col(31, s), green = (s: string) => col(32, s), dim = (s: string) => col(2, s), bold = (s: string) => col(1, s), yellow = (s: string) => col(33, s);

/** Text from the model, files, commands or tools, made safe to print: terminal control characters (which could move
 * the cursor, clear a line or recolour it, so a prompt shows a different command than the one that runs) and
 * direction-changing Unicode marks are shown as visible codes. Newlines and tabs stay (Windows line ends in a diff
 * read as plain line ends; in a command every \r is shown, and every space that is not the plain space). */
export function shown(s: string, exact = false): string {
  // NIGHT-50c: characters that print as nothing (zero-width space, soft hyphen, tag characters, ...) are shown too.
  return printable(s, exact);
}

/** NIGHT-41c: the first hint fits the folder: an empty one (only dotfiles such as .git) has no project to explain. */
export function tryHint(root: string): string {
  let names: string[] = [];
  try { names = fs.readdirSync(root).filter((n) => !n.startsWith('.')); } catch { /* unreadable: the usual hint */ return 'Try: explain this project'; }
  return names.length ? 'Try: explain this project' : 'This folder is empty. Try: make a small Python script that prints today\'s date';
}

export const HELP = `Type what you want done in this folder. r0 code asks before every file change and every command.
  /plan          plan mode: the model may only read, then proposes a plan
  /act           act mode (default): changes and commands, each after your yes
  /undo          put back the files of the last change (commands cannot be undone; a file changed since is
                 left alone, /undo force puts it back anyway)
  /format        run this project's formatter on the files changed in this session (asks first)
  /model [id]    show or pick the model (Verified models that passed a live tool test; Shielded ones with an invite)
  /mcp add NAME [KEY=VALUE ...] COMMAND [ARGS...]   start an MCP server (says what it can see first);
                 KEY=VALUE gives it a variable, KEY=$NAME copies one from your environment
  /mcp list | /mcp remove NAME
  /proof         every check of the latest enclave check: passed, warning, not checked or failed, with the
                 time (each request is checked again); /proof save writes it with the raw evidence to a file
  /status        enclave check, model, credits used (and free credits left)
  /clear         start a new conversation (files are not touched)
  /quit          leave`;

/** The project's formatter, by the files it has, or undefined. NIGHT-3f: each formatter gets only the changed files it
 *  formats (ruff with no file formatted the whole project, gofmt with none failed, cargo fmt formatted the whole crate,
 *  prettier and biome failed on a file type they do not know); quoting and program names fit Windows too; Python needs
 *  the project to name ruff or black (a pyproject.toml alone said nothing about which one, or if it is installed). */
export function findFormatter(root: string, win = process.platform === 'win32'): { name: string; pick: (files: string[]) => string[]; cmd: (files: string[]) => string } | undefined {
  const has = (f: string) => fs.existsSync(path.join(root, f));
  const read = (f: string) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return ''; } };
  const q = (fs: string[]) => fs.map((f) => (win ? `"${f}"` : `'${f.replace(/'/g, `'\\''`)}'`)).join(' ');
  const bin = (n: string) => (win ? `node_modules\\.bin\\${n}.cmd` : `node_modules/.bin/${n}`);
  const ext = (...e: string[]) => (f: string[]) => f.filter((x) => e.some((y) => x.toLowerCase().endsWith(y)));
  const all = (f: string[]) => f;
  if (has('node_modules/.bin/prettier')) return { name: 'prettier (from this project)', pick: all, cmd: (f) => `${bin('prettier')} --write --ignore-unknown ${q(f)}` };
  if (has('node_modules/.bin/biome')) return { name: 'biome (from this project)', pick: all, cmd: (f) => `${bin('biome')} format --write --files-ignore-unknown=true --no-errors-on-unmatched ${q(f)}` };
  if (has('go.mod')) return { name: 'gofmt', pick: ext('.go'), cmd: (f) => `gofmt -w ${q(f)}` };
  if (has('Cargo.toml')) {
    const ed = /^\s*edition\s*=\s*"(\d{4})"/m.exec(read('Cargo.toml'))?.[1] ?? '2015'; // Cargo's own default
    return { name: 'rustfmt', pick: ext('.rs'), cmd: (f) => `rustfmt --edition ${ed} ${q(f)}` };
  }
  const py = read('pyproject.toml');
  if (has('ruff.toml') || has('.ruff.toml') || /^\[tool\.ruff[\].]/m.test(py)) return { name: 'ruff format', pick: ext('.py', '.pyi'), cmd: (f) => `ruff format ${q(f)}` };
  if (/^\[tool\.black\]/m.test(py)) return { name: 'black', pick: ext('.py', '.pyi'), cmd: (f) => `black -q ${q(f)}` };
  return undefined;
}

export interface CliOptions { root: string; client: ModelClient; model?: string; plan?: boolean; input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream; banner?: string;
  /** S1-dev: Shielded models this invite may use (with tools); empty without R0_SHIELDED_INVITE */ shielded?: string[];
  /** C-launch: where credits come from. 'free': the public free tier (perDay a day per address), left() once known. */
  credits?: { kind: 'free' | 'code' | 'saved'; perDay?: number; left?: () => number | undefined };
  /** C-launch: check the enclave once before the first prompt (sends no text) */ verify?: (model: string) => Promise<VerifyResult>;
  /** NIGHT-4ah: the Verified model ids r0 lists now (undefined when r0 cannot be asked), so /model shows only what works */ listed?: () => Promise<string[] | undefined>;
  /** NIGHT-3g: a person types at a terminal (pastes are one message, answers only after their question); default: stdin is a TTY */ live?: boolean }

/** C-launch: hours and minutes until the free credits come back (00:00 UTC). */
export function untilReset(now = new Date()): string {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1), m = Math.max(1, Math.ceil((next - now.getTime()) / 60000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}
export const FREE_USED_UP = (now = new Date(), everyone = false) => `Today's free credits${everyone ? ' for everyone' : ''} are used up. Nothing was sent. They come back at 00:00 UTC (in ${untilReset(now)}).
To go on now: start again with a credit code, R0_CODE=r0c-... npx @r0computer/code
Credits you have on another computer are in its ~/.r0/sdk-credits.json: move that file here (same place).
More: https://docs.r0.computer/code.html#credits`;
/** NIGHT-54c: R0_CODE gave no credits, or the saved credits ran out. The SDK's own words ('nothing is bought without a
 *  wallet'; the reason only on the first call before SDK 0.3.50) left people with the same code in the shell of a
 *  second computer stuck: its credits are in the credits file of the computer that claimed it. Undefined: not that. */
export function creditsNote(message: string, kind: 'free' | 'code' | 'saved' | undefined): string | undefined {
  if (kind !== 'code' && kind !== 'saved') return undefined;
  const why = /the code gave no credits: ([^]*)$/.exec(message)?.[1] ?? (/^This code (was already used|has expired|is not known)/.test(message) ? message : '');
  if (!why && !/\d+ credits? and \d+ (is|are) left/.test(message)) return undefined;
  const used = /already used/i.test(why), lost = /expired|not known/i.test(why);
  const head = used ? 'R0_CODE was already used, on this computer or another one.' : /expired/i.test(why) ? 'R0_CODE has expired.'
    : /not known/i.test(why) ? 'R0_CODE is not known to r0 (check it for a typo).' : why ? `R0_CODE gave no credits: ${why.replace(/\.?$/, '.')}`
    : kind === 'code' ? 'No credits are left from R0_CODE.' : 'The credits in your credits file are used up.';
  return [`${head} Nothing was sent.`,
    ...(lost ? [] : ['Credits claimed or bought on another computer are in its ~/.r0/sdk-credits.json: move that file to the same place',
      'here (move, do not copy: each credit is spent only once) and start r0 code again.']),
    kind === 'code' ? 'To go on with today\'s free credits, start r0 code again without R0_CODE. Or start it with another code.'
      : 'To go on with today\'s free credits, start r0 code again (with no credits left in the file it uses the free ones).',
    'More: https://docs.r0.computer/code.html#credits'].join('\n');
}
/** NIGHT-3e: after a turn that ended without an answer, what happened to the message and what to do next. */
export function endNote(end: 'dropped' | 'partial', changed: boolean, noCredits = false): string {
  return end === 'dropped' ? 'Your message is not kept in the conversation, so it is not sent later with the next one. Type it again to try again.'
    // NIGHT-68c: out of credits, "go on" cannot work (the note above says how to get credits), so it is not offered
    : `The steps above were done${changed ? ' (/undo puts back the last file change)' : ''}.${noCredits ? '' : ' Say "go on" to continue, or ask something else.'}`;
}
/** NIGHT-3g: an answer to Allow?: y/yes allows, n/no/Enter refuses, other words refuse and go to the model as the
 *  user's reason ("no, use tabs"). */
export function allowAnswer(a: string): 'yes' | 'no' | 'note' {
  const t = a.normalize('NFKC').trim();
  if (/^(y|yes)[.!]?$/i.test(t)) return 'yes';
  if (!t || /^(n|no|nope)[.!]?$/i.test(t)) return 'no';
  return 'note';
}
/** NIGHT-50c: a yes to a [y/N] question; a full-width ｙ or ｙｅｓ (typed with a Japanese, Chinese or Korean input
 *  method switched on) counts as y. */
export const saidYes = (a: string | null | undefined) => /^(y|yes)$/i.test((a ?? '').normalize('NFKC').trim());
const isFreeUsedUp = (e: unknown) => (e as { status?: number })?.status === 429 || /free credits are used up/i.test(String((e as Error)?.message ?? ''));

const COMMANDS = ['/quit', '/exit', '/help', '/plan', '/act', '/undo', '/status', '/proof', '/clear', '/model', '/format', '/mcp'];
export async function runCli(o: CliOptions): Promise<void> {
  const out = o.output ?? process.stdout;
  const say = (s = '') => out.write(s + '\n');
  const src = o.input ?? process.stdin, term = !!(out as any).isTTY;
  // NIGHT-53c: in a terminal the terminal marks pasted text (bracketed paste), so a paste is one line the user sends with Enter
  const pi = term && (src as any).isTTY ? new PasteInput(src) : undefined;
  if (pi) src.pipe(pi);
  const rl = readline.createInterface({ input: pi ?? src, output: out, terminal: term });
  let pasteOn = false;
  const setPaste = (on: boolean) => { if (pi && pasteOn !== on) { pasteOn = on; try { out.write(on ? PASTE_ON : PASTE_OFF); } catch { /* output gone */ } } };
  setPaste(true);
  // turned off again whenever r0 code is not reading: stopped with Ctrl+Z (a shell that does not know the mode would get
  // the markers in its pastes), closed, ended
  if (pi) pi.onSuspend = () => setPaste(false);
  const pasteOff = () => setPaste(false);
  process.on('exit', pasteOff);
  rl.on('close', () => { setPaste(false); process.off('exit', pasteOff); if (pi) { src.unpipe(pi); (src as any).pause?.(); } });
  // NIGHT-3g: in a terminal, a paste of several lines (an error with its stack trace) used to become one message per
  // line, and the lines left over were taken as answers to the next Allow? question, so a pasted "y" could allow a
  // change the user never saw. Now lines that come in one burst at the prompt are one message, and an answer counts only
  // when typed after its question was shown, on its own. Piped input (scripts, tests) keeps one line per answer.
  const live = o.live ?? !!((o.input ?? process.stdin) as any).isTTY;
  // NIGHT-51c: Ctrl+Z then fg. Node's readline stops the program and, when it goes on, pauses its input; nothing woke it
  // again, so r0 code ended at once ("unsettled top-level await") and the conversation and /undo were gone. Now the
  // input goes on and readline redraws the question or prompt that was open (rl.setPrompt in next and answer) with what was typed.
  const onCont = () => { setPaste(true); rl.resume(); };
  rl.on('SIGCONT', onCont);
  const BURST = 40; // ms: a person cannot press Enter twice this fast; a paste arrives faster
  const lines: { text: string; at: number; n: number }[] = []; let wake: (() => void) | undefined; let closed = false;
  rl.on('line', (l) => { const u = unpaste(l, pi); lines.push({ text: u.text, at: Date.now(), n: u.lines }); const w = wake; wake = undefined; w?.(); });
  rl.on('close', () => { closed = true; const w = wake; wake = undefined; w?.(); });
  const arrive = (ms?: number) => new Promise<void>((ok) => { wake = ok; if (ms !== undefined) setTimeout(() => { if (wake === ok) wake = undefined; ok(); }, ms).unref?.(); });
  const pause = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));
  /** Wakes a pending read (Ctrl+C) so it returns an empty answer. */
  let cancelRead: (() => void) | undefined;
  /** The next line; with `burst`, every line that came right after it too (one pasted block). */
  const take = async (burst: boolean): Promise<{ text: string; n: number }[] | null> => {
    let cancelled = false; cancelRead = () => { cancelled = true; const w = wake; wake = undefined; w?.(); };
    try {
      while (!lines.length && !closed && !cancelled) await arrive();
      if (cancelled) return [{ text: '', n: 1 }];
      if (!lines.length) return null;
      const got = [lines.shift()!];
      if (!live || !burst) return [got[0]];
      for (;;) {
        while (lines.length && lines[0].at - got[got.length - 1].at < BURST) got.push(lines.shift()!);
        if (lines.length || closed || Date.now() - got[got.length - 1].at >= BURST) break;
        await arrive(BURST - (Date.now() - got[got.length - 1].at));
      }
      // NIGHT-53c: a terminal without bracketed paste: a pasted block without a final line break leaves its last line
      // in the line being typed; it is part of the paste, so the message waits for the Enter that ends it
      if (got.length > 1 && rl.line) {
        while (!lines.length && !closed && !cancelled) await arrive();
        if (cancelled) return [{ text: '', n: 1 }];
        if (lines.length) got.push(lines.shift()!);
      }
      return got;
    } finally { cancelRead = undefined; }
  };
  /** A message at the prompt (a pasted block is one message). */
  const next = async (prompt: string): Promise<string | null> => {
    out.write(prompt); rl.setPrompt(prompt);
    const got = await take(true); rl.setPrompt('');
    if (!got) return null;
    const n = got.reduce((a, g) => a + g.n, 0);
    if (n > 1) say(dim(`(${n} lines pasted: sent as one message)`));
    return got.map((g) => g.text).join('\n');
  };
  /** An answer to a question (Allow?, Send?, a file name): in a terminal only a line typed after the question appeared,
   *  alone. Lines typed or pasted while the model was working are not taken as the answer. */
  const answer = async (prompt: string): Promise<string | null> => {
    // NIGHT-53c: text typed or pasted without Enter while the model was working sat in the line being typed, out of
    // sight below the question, and the user's Enter then sent it as the answer ("y" allowed a change)
    const half = live && term && !!rl.line;
    if (half) { (rl as any).line = ''; (rl as any).cursor = 0; if (pi) pi.pasted = 0; }
    if (live && (lines.length || half)) {
      const n = lines.length + (half ? 1 : 0); lines.length = 0;
      say(yellow(`(${n} line${n === 1 ? '' : 's'} typed while r0 code was working ${n === 1 ? 'was' : 'were'} not used as the answer and ${n === 1 ? 'is' : 'are'} not sent. Answer the question below.)`));
    }
    for (;;) {
      out.write(prompt); rl.setPrompt(prompt);
      const got = await take(live); rl.setPrompt('');
      if (!got) return null;
      const n = got.reduce((a, g) => a + g.n, 0);
      if (n === 1) return got[0].text;
      say(yellow(`That was ${n} lines at once (pasted text), not an answer. Nothing was done with it. Type the answer and press Enter.`));
    }
  };

  let ctrl: AbortController | undefined;
  const ask: Ask = async (q) => {
    if (ctrl?.signal.aborted) return false;
    say('');
    // NIGHT-52c: the question's title in bold in the terminal's own text colour: bold yellow is drawn as bright yellow by
    // many terminals (macOS Terminal, iTerm2, xterm), about 1.3:1 on a light background
    say(bold(shown(q.title)));
    if (q.kind === 'write') say(shown(q.detail).split('\n').map((l) => (l.startsWith('+') && !l.startsWith('+++') ? green(l) : l.startsWith('-') && !l.startsWith('---') ? red(l) : l.startsWith('@@') ? dim(l) : l)).join('\n'));
    else say(shown(q.detail, q.kind === 'command'));
    const a = ((await answer(bold('Allow? [y/N, or say what to do instead] '))) ?? '').trim();
    const v = allowAnswer(a);
    if (v === 'yes') return true;
    // NIGHT-3g: anything else than y or n is a no with the user's reason, which goes to the model with the refusal
    if (v === 'note' && !ctrl?.signal.aborted) { ws.note = a.slice(0, 2000); say('Not allowed. Your words go to the model with the refusal.'); }
    return false;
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
    const a = (await answer(bold(`Send to ${agent.model}? [y/N] `))) ?? '';
    consented = saidYes(a);
    if (!consented) say('Nothing was sent. /model picks a Verified model.');
    return consented;
  };
  const freeLeft = () => (o.credits?.kind === 'free' ? o.credits.left?.() : undefined);
  const creditLine = () => { const l = freeLeft(); return o.credits?.kind !== 'free' ? '' : l === undefined ? ` · free: ${o.credits.perDay ?? 20} credits a day` : ` · ${l} free credit${l === 1 ? '' : 's'} left today`; };
  let warnedLow = false;
  const status = () => isShielded(agent.model) ? `${yellow("Shielded: the model's provider reads this")} · ${agent.model} · ${agent.calls} request${agent.calls === 1 ? '' : 's'} · ${agent.mode} mode` : `${agent.verification ? (agent.verification.state === 'verified' ? green(`enclave verified (${agent.verification.provider})`) : yellow(`enclave ${agent.verification.state === 'degraded' ? 'partly verified' : agent.verification.state} (${agent.verification.provider})`)) : dim('enclave not checked yet')} · ${agent.model} · ${agent.spent} credit${agent.spent === 1 ? '' : 's'} · ${agent.calls} request${agent.calls === 1 ? '' : 's'}${creditLine()} · ${agent.mode} mode`;

  // CODE-proof: r0 code's own full check (start, or fetched for /proof), with every value and the raw evidence
  let fullCheck: FullCheck | undefined;
  const width = () => Math.max(20, Math.min(120, (out as any).columns || 80));
  /** The full check that goes with the latest request: fetched again (free, sends no text) when the last one was of
   *  another model or another enclave. */
  const proofData = async () => {
    const req = agent.lastCheck && agent.lastCheck.model === agent.model ? agent.lastCheck : undefined;
    const stale = !fullCheck || fullCheck.model !== agent.model || (req?.measurement && fullCheck.measurement && req.measurement !== fullCheck.measurement);
    if (stale && o.verify) {
      out.write(dim('Fetching the full check of this enclave...'));
      try { const v = await o.verify(agent.model); if (v.full) fullCheck = v.full; } catch { /* shown without values */ }
      out.write(tty ? '\r\x1b[2K' : '\n');
    }
    return { model: agent.model, req, full: fullCheck && fullCheck.model === agent.model ? fullCheck : undefined };
  };
  const proof = async (rest: string[]) => {
    if (isShielded(agent.model)) { say(proofLines({ model: agent.model, shielded: true, width: width() }).join('\n')); return; }
    const d = await proofData();
    if (rest[0] !== 'save') { say(proofLines({ ...d, width: width(), paint: { green, yellow, red, dim } }).join('\n')); return; }
    if (!d.req && !d.full) { say('Nothing to save yet: no enclave check has run.'); return; }
    const name = (rest.slice(1).join(' ') || ((await answer('Save the proof report to which file? (Enter cancels) ')) ?? '')).trim();
    if (!name) { say('Not saved.'); return; }
    const file = path.resolve(ws.root, name);
    const there = fs.existsSync(file);
    if (there && fs.statSync(file).isDirectory()) { say(`${shown(file)} is a folder. Not saved.`); return; }
    const ok = saidYes(await answer(bold(`Write the report with the raw evidence (no conversation text) to ${shown(file)}${there ? ', replacing that file' : ''}? [y/N] `)));
    if (!ok) { say('Not saved.'); return; }
    try { fs.writeFileSync(file, proofFile(d, file)); say(`Saved: ${shown(file)}`); } catch (e) { say(red(`Not saved: ${shown((e as Error).message)}`)); }
  };

  say(o.banner ?? `${bold('r0 code')} ${VERSION} (early) in ${homeShort(ws.root)}`);
  say(isShielded(agent.model) ? `Model ${agent.model}, ${yellow('Shielded')}: its provider reads what is sent (you are asked once first).` : `Model ${agent.model}, ${green('Verified')}: checked in hardware, encrypted on this computer.`);
  if (o.credits?.kind === 'free') say(`Free: ${o.credits.perDay ?? 20} credits a day, enough for about 3 small tasks. No sign-up.`);
  say('It asks before every file change and every command. /help lists commands, /quit leaves.');
  // NIGHT-3ae: started in the home folder or at the top of the disk, ask before anything is read or sent
  const broad = broadFolder(ws.root);
  if (broad) {
    say(''); say(yellow(BROAD_NOTE(broad)));
    if (!saidYes(await answer(bold('Go on in this folder anyway? [y/N] ')))) { say('Nothing was read or sent.'); rl.close(); return; }
  }
  if (o.verify && !isShielded(agent.model)) {
    out.write(dim('Checking the enclave...'));
    const v = await Promise.race([o.verify(agent.model), new Promise<VerifyResult>((ok) => setTimeout(() => ok({ state: 'slow', provider: '' }), 30_000).unref())]);
    out.write(tty ? '\r\x1b[2K' : '\n');
    if (v.full) fullCheck = v.full;
    const at = v.verifiedAt ? ` at ${localTime(v.verifiedAt, true)}` : '';
    if (v.state === 'verified') { agent.verification = { state: v.state, provider: v.provider }; say(green(`Enclave verified (${v.provider})${at}: the hardware report, its signatures and the model's key all checked out. /proof shows every check.`)); }
    else if (v.state === 'degraded') { agent.verification = { state: v.state, provider: v.provider }; say(yellow(`Enclave partly verified (${v.provider})${at}: the check passed with a warning. /proof shows every check; --strict refuses these.`)); }
    else if (v.state === 'slow' || v.state === 'unknown') say(dim('Enclave not checked yet: it is checked before the first request.'));
    else if (v.state === 'unreachable') say(yellow(`Enclave not checked: ${shown(v.reason ?? 'r0 could not be reached').replace(/\.?$/, '.').slice(0, 240)} Nothing is sent until a check passes.`));
    else say(red(`Enclave check did not pass${v.reason ? `: ${shown(v.reason).slice(0, 200).replace(/[.\s]+$/, '')}` : ''}. Nothing is sent unless a fresh check passes; /model picks another model.${v.full ? ' /proof shows every check.' : ''}`));
  }
  say(dim(tryHint(ws.root)));
  // NIGHT-3: Ctrl+C during a turn stops it (the request is cancelled, an open Allow? prompt counts as no, nothing more is
  // sent) and comes back to the prompt; at the prompt it leaves. In a terminal readline reads Ctrl+C itself and never
  // raises the process signal, so both are wired to this.
  const onSig = () => {
    if (ctrl) {
      if (!ctrl.signal.aborted) { ctrl.abort(); say('\n(stopping: nothing more is sent)'); }
      cancelRead?.();
    } else { say(''); rl.close(); }
  };
  process.on('SIGINT', onSig);
  rl.on('SIGINT', onSig);
  // NIGHT-51c: a closed terminal or dropped SSH session (SIGHUP) or a kill (SIGTERM) ends r0 code; the command it was
  // running and the MCP servers end with it instead of going on unseen. Nothing is written to a terminal that is gone.
  const onEnd = (sig: NodeJS.Signals) => {
    const n = stopCommands(); mcp.stopAll();
    if (sig === 'SIGTERM') { try { say(''); say(yellow(`r0 code was ended (SIGTERM)${n ? '; the command it was running was stopped too' : ''}.`)); } catch { /* output gone */ } }
    try { rl.close(); } catch { /* gone */ }
    process.exit(sig === 'SIGHUP' ? 129 : 143);
  };
  process.on('SIGHUP', onEnd); process.on('SIGTERM', onEnd);
  const onExit = () => { stopCommands(); };
  process.on('exit', onExit);
  try {
    for (;;) {
      const line = await next(`\n${agent.mode === 'plan' ? 'plan' : 'r0'}> `);
      if (line === null) break;
      const t = line.trim();
      if (!t) continue;
      // NIGHT-53c: a pasted error or log that starts with a path (/home/...) is a message, not an unknown command
      if (t.startsWith('/') && !(t.includes('\n') && !COMMANDS.includes(t.split(/\s+/)[0]))) {
        const [cmd, ...rest] = t.split(/\s+/);
        if (cmd === '/quit' || cmd === '/exit') break;
        else if (cmd === '/help') say(HELP);
        else if (cmd === '/plan') { agent.mode = 'plan'; say('Plan mode: the model may only read and will propose a plan.'); }
        else if (cmd === '/act') { agent.mode = 'act'; say('Act mode: changes and commands, each after your yes.'); }
        else if (cmd === '/undo') say(ws.undo(rest[0] === 'force'));
        else if (cmd === '/status') { say(status()); if (!isShielded(agent.model)) say(dim('/proof shows every check of the latest enclave check and when it ran.')); }
        else if (cmd === '/proof') await proof(rest);
        else if (cmd === '/clear') { agent.messages = []; say('New conversation.'); }
        else if (cmd === '/model') {
          // NIGHT-4ah: a model leaves r0's list when its provider takes it down or its check stops passing (GLM 5.3 Flash on
          // 2026-12-28); the fixed list kept offering it and every request then failed
          const now = await o.listed?.().catch(() => undefined), offered = now ? CODING_MODELS.filter((m) => now.includes(m)) : CODING_MODELS;
          if (!rest[0]) { const gone = CODING_MODELS.filter((m) => !offered.includes(m)); say(`Model: ${agent.model}\nVerified (checked in hardware, encrypted on this computer):\n` + offered.map((m) => '  ' + m).join('\n') + (gone.length ? '\n' + dim(`Not listed by r0 right now: ${gone.join(', ')}`) : '') + (shieldedOk.length ? `\nShielded (the model's provider reads what is sent; your invite):\n` + shieldedOk.map((m) => '  ' + m).join('\n') : '')); continue; }
          if (CODING_MODELS.includes(rest[0]) && !offered.includes(rest[0])) { say(`r0 does not list ${rest[0]} right now: its provider took it down or its enclave check stopped passing. /model lists the models that work now.`); continue; }
          if (!CODING_MODELS.includes(rest[0]) && !shieldedOk.includes(rest[0])) { say(`Not offered: ${rest[0]}. ${isShielded(rest[0]) ? 'Shielded models need an invite code in R0_SHIELDED_INVITE and must take tools' : 'r0 code offers only Verified models that passed a live tool test'} (/model lists them).`); continue; }
          agent.model = rest[0]; say(`Model: ${agent.model}`);
          if (isShielded(agent.model)) say(yellow("Shielded: the model's provider reads this. You are asked before the first request."));
        } else if (cmd === '/format') {
          const f = findFormatter(ws.root);
          const files = [...new Set(ws.history.flatMap((h) => h.files.map((x) => ws.rel(x.file))))].filter((x) => fs.existsSync(path.join(ws.root, x)));
          if (!f) { say('No formatter found in this project (prettier or biome in node_modules, go.mod, Cargo.toml, ruff.toml, or [tool.ruff] or [tool.black] in pyproject.toml).'); continue; }
          if (!files.length) { say('No files changed in this session.'); continue; }
          const mine = f.pick(files);
          if (!mine.length) { say(`None of the ${files.length} changed file${files.length === 1 ? '' : 's'} is one ${f.name} formats. Nothing to do.`); continue; }
          const c = f.cmd(mine);
          if (await ask({ kind: 'command', title: `Format ${mine.length} file${mine.length === 1 ? '' : 's'} with ${f.name}?`, detail: c })) {
            const before = new Map(mine.map((x) => { const a = path.join(ws.root, x); return [a, fs.readFileSync(a, 'utf8')] as [string, string]; }));
            say(await runShell(c, ws.root, 120_000));
            const n = ws.record(`Format ${mine.length} file${mine.length === 1 ? '' : 's'}`, before);
            say(n ? `${n} file${n === 1 ? '' : 's'} changed by the formatter. /undo takes the formatting back.` : 'The formatter changed nothing.');
          }
        } else if (cmd === '/mcp') {
          const [sub, name, ...more] = rest;
          if (sub === 'list') say(mcp.servers.size ? shown(mcp.list()) : 'No MCP servers.');
          else if (sub === 'remove' && name) { mcp.remove(name); say(`Removed ${name}.`); }
          else if (sub === 'add' && name && more.length) {
            const { spec, error } = parseAdd(more);
            if (!spec) { say(red(error!)); continue; }
            say(mcpNotice(name, spec));
            if (!(await ask({ kind: 'mcp', title: `Start MCP server ${name}?`, detail: '' }))) { say('Not started.'); continue; }
            try { const tools = await mcp.add(name, spec); say(`${name}: ${tools.length} tool${tools.length === 1 ? '' : 's'} (${tools.join(', ') || 'none'}). Each call asks you first.`); }
            catch (e) { say(red(`Could not start ${name}: ${(e as Error).message}`)); }
          } else say('Use: /mcp add NAME [KEY=VALUE ...] COMMAND [ARGS...], /mcp list, /mcp remove NAME');
        } else say(`Unknown command ${cmd}. /help lists them.`);
        continue;
      }
      if (!(await consent())) continue;
      ctrl = new AbortController(); let noCredits = false;
      ws.signal = ctrl.signal;
      try {
        await agent.turn(t, (e) => {
          if (e.type === 'text') { if (e.text.trim()) say('\n' + shown(e.text.trim())); }
          // NIGHT-52c: what was run, read or changed is read in full, so not faint (terminals draw faint text at about 3.7:1)
          else if (e.type === 'tool') say(shown(`· ${e.name} ${e.args.length > 120 ? e.args.slice(0, 120) + '…' : e.args} -> ${e.result.split('\n')[0].slice(0, 120)}`));
          else if (e.type === 'stop') say(yellow(shown(e.reason)));
          else if (e.type === 'note') say(yellow(e.text));
        }, ctrl.signal);
      } catch (e) {
        const msg = String((e as Error)?.message ?? '');
        noCredits = !ctrl.signal.aborted && ((o.credits?.kind === 'free' && isFreeUsedUp(e)) || !!creditsNote(msg, o.credits?.kind));
        say(ctrl.signal.aborted ? red('Stopped.') : isContextError(e) ? red(contextErrorText(agent.model)) : o.credits?.kind === 'free' && isFreeUsedUp(e) ? yellow(FREE_USED_UP(new Date(), /for everyone/.test(String((e as Error)?.message)))) : creditsNote(String((e as Error)?.message ?? ''), o.credits?.kind) ? yellow(creditsNote(String((e as Error).message), o.credits?.kind)!) : red(`${agent.lastEnd === 'dropped' ? 'Not answered' : 'Broke off'}: ${shown(String((e as Error).message)).replace(/\.?$/, '.')}`));
      } finally { ctrl = undefined; ws.signal = undefined; }
      if (agent.lastEnd !== 'done') say(endNote(agent.lastEnd, ws.history.length > 0, noCredits));
      say(dim(status()));
      const l = freeLeft();
      if (l !== undefined && l <= 3 && !warnedLow) { warnedLow = true; say(yellow(l === 0 ? `No free credits left today. They come back at 00:00 UTC (in ${untilReset()}).` : `Only ${l} free credit${l === 1 ? '' : 's'} left today (each step costs about 1).`)); }
    }
  } finally {
    process.off('SIGINT', onSig); process.off('SIGHUP', onEnd); process.off('SIGTERM', onEnd); process.off('exit', onExit);
    mcp.stopAll(); rl.close();
  }
}
