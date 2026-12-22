// X7: "Watch an agent pay and think" on agents.r0.computer. The page reads the last real run of the example agent
// (GET /v1/demo/agent) and may start a new one (POST /v1/demo/agent/run), served under api.r0.computer/v1/ (no new
// web server route). The agent is a separate program (cli/src/demoAgent.ts, bundled to r0-demo-agent.mjs) with its own
// Base Sepolia test wallet; it is started with a question NUMBER only, so no visitor input ever reaches it.
// Limits (owner decision k, 2026-12-22): one run at a time, RUNS_PER_DAY live runs per UTC day on the demo's OWN counter
// (agent-demo/live.json; never the operator's grant for their own tests), RUNS_PER_CALLER starts per caller address per day.
// Kept on disk (data dir, agent-demo/): the last successful run (shown by default), the latest try, the day's counts.
// Caller addresses are counted in memory only, for the day, and never written anywhere.
import fs from 'node:fs';
import path from 'node:path';
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { json, type Handler, type Req } from './types.ts';

export const RUNS_PER_DAY = 20;
export const RUNS_PER_CALLER = 3;
export const RUN_TIMEOUT_MS = 180_000;
export const STEP_IDS = ['wallet', 'enclave', 'pay', 'ask', 'answer'] as const;
type StepId = typeof STEP_IDS[number];
const MAX_OUT = 64 * 1024;

export interface Step { id: StepId; state: 'wait' | 'run' | 'ok' | 'fail'; text: string; links?: { text: string; href: string }[] }
export interface Run { id: number; startedAt: string; endedAt?: string; ok?: boolean; model: string; steps: Step[]; answer?: string; receiptHash?: string }
interface Day { day: string; runs: number; total: number }

export interface AgentDemoOpts {
  dir: string;                 // data dir for agent-demo/*.json
  script: string;              // the bundled agent program
  keyFile: string;             // .secrets/agent-demo.env with R0_DEMO_KEY=
  progressFile?: string;       // one line per live run, without text
  model?: string;
  api?: string;
  rpc?: string;
  now?: () => number;
  spawn?: (cmd: string, args: string[], o: { env: Record<string, string> }) => Pick<ChildProcess, 'stdout' | 'on' | 'kill'>;
}

const today = (t: number) => new Date(t).toISOString().slice(0, 10);
const LINK_RE = /^https:\/\/(sepolia\.basescan\.org|proof\.r0\.computer)\//;
const clean = (s: unknown, n: number) => String(s ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, n);

function readJson<T>(f: string): T | undefined { try { return JSON.parse(fs.readFileSync(f, 'utf8')) as T; } catch { return undefined; } }
function writeJson(f: string, v: unknown) { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); fs.writeFileSync(f + '.tmp', JSON.stringify(v), { mode: 0o600 }); fs.renameSync(f + '.tmp', f); }
function readKey(file: string): string | undefined {
  try { const m = /^R0_DEMO_KEY=(0x[0-9a-fA-F]{64})\s*$/m.exec(fs.readFileSync(file, 'utf8')); return m?.[1]; } catch { return undefined; }
}

export class AgentDemo {
  private current?: Run;
  private now: () => number;
  private callers = { day: '', n: new Map<string, number>() };
  constructor(private o: AgentDemoOpts) { this.now = o.now ?? Date.now; }
  private f = (n: string) => path.join(this.o.dir, 'agent-demo', n);
  last(): Run | undefined { return readJson<Run>(this.f('last.json')); }
  latest(): Run | undefined { return readJson<Run>(this.f('latest.json')); }
  private day(): Day {
    const d = readJson<Day>(this.f('day.json')), t = today(this.now());
    const total = Number.isInteger(d?.total) ? d!.total : 0;
    return d && d.day === t && Number.isInteger(d.runs) ? { day: t, runs: d.runs, total } : { day: t, runs: 0, total };
  }
  ready(): boolean { return fs.existsSync(this.o.script) && !!readKey(this.o.keyFile); }

  state() {
    const d = this.day();
    const why = !this.ready() ? 'not_set_up' : this.current ? 'running' : d.runs >= RUNS_PER_DAY ? 'daily_limit' : undefined;
    return { network: 'Base Sepolia (testnet)', limit: RUNS_PER_DAY, used: d.runs, left: Math.max(0, RUNS_PER_DAY - d.runs), perVisitor: RUNS_PER_CALLER, canRun: !why, ...(why ? { why } : {}), current: this.current, last: this.last(), latest: this.latest() };
  }

  /** Starts a run, or says why not. `caller` is the address the request came from (only counted, never stored with a run). */
  start(caller: string): { status: number; body: object } {
    if (!this.ready()) return { status: 503, body: { error: 'The example agent is not set up yet.', why: 'not_set_up' } };
    if (this.current) return { status: 409, body: { error: 'A run is going on right now: watch it.', why: 'running', current: this.current } };
    const d = this.day();
    if (d.runs >= RUNS_PER_DAY) return { status: 429, body: { error: `Today's ${RUNS_PER_DAY} live runs are used up. The last run is shown instead.`, why: 'daily_limit' } };
    if (this.callers.day !== d.day) this.callers = { day: d.day, n: new Map() };
    if ((this.callers.n.get(caller) ?? 0) >= RUNS_PER_CALLER) return { status: 429, body: { error: `You started ${RUNS_PER_CALLER} live runs today; others get a turn too.`, why: 'caller_limit' } };
    const id = d.total + 1;
    writeJson(this.f('day.json'), { day: d.day, runs: d.runs + 1, total: id });
    this.callers.n.set(caller, (this.callers.n.get(caller) ?? 0) + 1);
    const model = this.o.model ?? 'Qwen/Qwen3.6-35B-A3B-FP8';
    const run: Run = { id, startedAt: new Date(this.now()).toISOString(), model, steps: STEP_IDS.map((s) => ({ id: s, state: 'wait', text: '' })) };
    this.current = run;
    const env: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp', R0_DEMO_KEY: readKey(this.o.keyFile)!, R0_DEMO_QUESTION: String(id - 1), R0_DEMO_MODEL: model, R0_LIVE_COUNTER: this.f('live.json'), R0_LIVE_LIMIT: String(RUNS_PER_DAY), ...(this.o.api ? { R0_API: this.o.api } : {}), ...(this.o.rpc ? { R0_RPC_BASE_SEPOLIA: this.o.rpc } : {}) };
    let child: ReturnType<NonNullable<AgentDemoOpts['spawn']>>;
    try { child = (this.o.spawn ?? ((c, a, o) => nodeSpawn(c, a, { env: o.env, stdio: ['ignore', 'pipe', 'ignore'] })))(process.execPath, [this.o.script], { env }); }
    catch { this.finish(run, false); return { status: 500, body: { error: 'The example agent could not start.' } }; }
    let buf = '', seen = 0, done = false;
    const timer = setTimeout(() => { child.kill('SIGKILL'); end(false, 'It took longer than three minutes and was stopped.'); }, RUN_TIMEOUT_MS);
    timer.unref?.();
    const end = (ok: boolean, why?: string) => {
      if (done) return; done = true; clearTimeout(timer);
      if (why) { const s = run.steps.find((x) => x.state === 'run') ?? run.steps.find((x) => x.state === 'wait'); if (s) { s.state = 'fail'; s.text = why; } }
      for (const s of run.steps) if (s.state === 'run') s.state = 'fail';
      this.finish(run, ok && run.steps.every((s) => s.state === 'ok'));
    };
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (c: string) => {
      if ((seen += c.length) > MAX_OUT) { child.kill('SIGKILL'); return; }
      buf += c;
      for (let i; (i = buf.indexOf('\n')) >= 0;) { this.apply(run, buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
    child.on('error', () => end(false, 'The example agent could not start.'));
    child.on('close', (code: number | null) => end(code === 0, code === 0 ? undefined : run.steps.some((s) => s.state === 'fail') ? undefined : 'The example agent stopped without saying why.'));
    return { status: 202, body: { started: id, current: run } };
  }

  /** Takes one line of the agent's output; anything unexpected is ignored. */
  private apply(run: Run, line: string) {
    let e: any; try { e = JSON.parse(line); } catch { return; }
    const s = run.steps.find((x) => x.id === e?.step);
    if (!s || !['run', 'ok', 'fail'].includes(e.state)) return;
    s.state = e.state; s.text = clean(e.text, 400);
    const links = Array.isArray(e.links) ? e.links.filter((l: any) => typeof l?.href === 'string' && LINK_RE.test(l.href) && l.href.length < 200).slice(0, 3).map((l: any) => ({ text: clean(l.text, 60), href: l.href })) : [];
    if (links.length) s.links = links; else delete s.links;
    if (s.id === 'answer' && e.state === 'ok') { run.answer = clean(e.answer, 1300); if (/^0x[0-9a-f]{64}$/i.test(e.receiptHash ?? '')) run.receiptHash = e.receiptHash; }
  }

  private finish(run: Run, ok: boolean) {
    run.endedAt = new Date(this.now()).toISOString(); run.ok = ok;
    this.current = undefined;
    writeJson(this.f('latest.json'), run);
    if (ok) writeJson(this.f('last.json'), run);
    const paid = run.steps.find((s) => s.id === 'ask')!.state !== 'wait'; // the agent counts its live request just before this step
    if (paid && this.o.progressFile) {
      const failed = run.steps.find((s) => s.state === 'fail');
      try { fs.appendFileSync(this.o.progressFile, `- ${run.endedAt.slice(0, 16).replace('T', ' ')} UTC: live request, agents.r0.computer example agent run ${run.id} (${this.day().runs}/${RUNS_PER_DAY} today): ${run.model}, ${ok ? 'ok, paid and answered with a receipt' : `stopped at ${failed?.id ?? '?'}: ${failed?.text.slice(0, 120) ?? ''}`}\n`); } catch { /* the log is best effort */ }
    }
  }

  routes(): Record<string, Handler> {
    const cors = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
    return {
      'GET /v1/demo/agent': async () => json(200, this.state(), cors),
      'POST /v1/demo/agent/run': async (r: Req) => {
        if (r.body.length) return json(400, { error: 'This takes no input: the example agent asks only its own fixed questions.' }, cors);
        const s = this.start(r.ip ?? 'unknown');
        return json(s.status, s.body, cors);
      },
    };
  }
}
