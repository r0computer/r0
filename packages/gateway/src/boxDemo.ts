// BOX-page: agents.r0.computer/blackbox. A visitor picks one of four made-up market moments (cli/src/boxMoments.ts);
// the example agent (cli/src/boxAgent.ts, bundled to r0-box-agent.mjs, the example agent's own test wallet) gives it
// to a Verified model and the page shows the record with its receipt, checked on the visitor's device.
// Served under api.r0.computer/v1/: GET /v1/demo/box (limits, r0's receipt key, the last real record of each moment)
// and POST /v1/demo/box/run?moment=N (no body; answers when the run ends).
// Limits: one run at a time, BOX_RUNS_PER_DAY live runs per UTC day on the box's OWN counter (box/live.json; not the
// operator's grant, not the agents page demo), BOX_RUNS_PER_CALLER per caller address per day (in memory only).
// When no live run can happen, the page shows the last real record of that moment and says so.
// Records hold only the fixed made-up moment, the model's answer and the receipt (its salt included: the text is
// public, so anyone can check it). Never anything about the visitor.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { json, type Handler, type Req } from './types.ts';
import { isReceipt } from '../../attest/src/receiptCheck.ts';
import { leafOf, type Receipt, type ReceiptProof } from '../../attest/src/receipt.ts';
import { BOX_MOMENTS } from '../../cli/src/boxMoments.ts';

export const BOX_RUNS_PER_DAY = 40;
export const BOX_RUNS_PER_CALLER = 3;
export const BOX_TIMEOUT_MS = 45_000;
const MAX_OUT = 256 * 1024;

export interface BoxRecord { id: number; moment: number; at: string; model: string; ms: number; receipt: Receipt }
interface Day { day: string; runs: number; total: number }
/** What the receipt book knows about a leaf (ReceiptBook.proof). */
export type ProofOf = (leaf: string) => { status: string; root?: string; proof?: string[]; anchored?: { network?: string; txHash?: string; block?: number; batch?: number } } | undefined;

export interface BoxDemoOpts {
  dir: string; script: string; keyFile: string;
  signer: () => string;               // r0's receipt key (address)
  proofOf?: ProofOf;
  nextAt?: () => number;              // next anchoring round (unix ms; the planned time, stable between calls)
  every?: () => number;               // ANCHOR-1min: the interval between rounds (ms)
  chainOf?: (network: string) => number | undefined;
  contractOf?: (chainId: number) => string | undefined;
  progressFile?: string;
  model?: string; api?: string; rpc?: string;
  now?: () => number;
  spawn?: (cmd: string, args: string[], o: { env: Record<string, string> }) => Pick<ChildProcess, 'stdout' | 'on' | 'kill'>;
}

const today = (t: number) => new Date(t).toISOString().slice(0, 10);
function readJson<T>(f: string): T | undefined { try { return JSON.parse(fs.readFileSync(f, 'utf8')) as T; } catch { return undefined; } }
function writeJson(f: string, v: unknown) { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); fs.writeFileSync(f + '.tmp', JSON.stringify(v), { mode: 0o600 }); fs.renameSync(f + '.tmp', f); }
function readKey(file: string): string | undefined {
  try { const m = /^R0_DEMO_KEY=(0x[0-9a-fA-F]{64})\s*$/m.exec(fs.readFileSync(file, 'utf8')); return m?.[1]; } catch { return undefined; }
}

export class BoxDemo {
  private running = false;
  private now: () => number;
  private callers = { day: '', n: new Map<string, number>() };
  constructor(private o: BoxDemoOpts) { this.now = o.now ?? Date.now; }
  private f = (n: string) => path.join(this.o.dir, 'box', n);
  ready(): boolean { return fs.existsSync(this.o.script) && !!readKey(this.o.keyFile); }
  private day(): Day {
    const d = readJson<Day>(this.f('day.json')), t = today(this.now());
    const total = Number.isInteger(d?.total) ? d!.total : 0;
    return d && d.day === t && Number.isInteger(d.runs) ? { day: t, runs: d.runs, total } : { day: t, runs: 0, total };
  }
  /** The last real record of a moment, with the path to its batch once r0 has anchored it (unsigned, and checked
   *  again on the device against the root the contract holds). */
  record(m: number): BoxRecord | undefined {
    const r = readJson<BoxRecord>(this.f(`moment-${m}.json`));
    if (!r || !isReceipt(r.receipt)) return undefined;
    const p = this.o.proofOf?.(leafOf(r.receipt.receiptHash));
    const chainId = p?.anchored?.network ? this.o.chainOf?.(p.anchored.network) : undefined;
    const contract = chainId !== undefined ? this.o.contractOf?.(chainId) : undefined;
    if (p?.status === 'anchored' && p.root && p.proof && chainId && contract) {
      const anchor: ReceiptProof = { v: 1, chainId, contract, root: p.root, proof: p.proof, ...(p.anchored?.block !== undefined ? { block: p.anchored.block } : {}), ...(p.anchored?.batch !== undefined ? { batch: p.anchored.batch } : {}), ...(p.anchored?.txHash ? { tx: p.anchored.txHash } : {}) };
      return { ...r, receipt: { ...r.receipt, anchor } };
    }
    return r;
  }

  why(): string | undefined {
    if (!this.ready()) return 'not_set_up';
    if (this.running) return 'running';
    if (this.day().runs >= BOX_RUNS_PER_DAY) return 'daily_limit';
    return undefined;
  }

  state() {
    const d = this.day(), why = this.why();
    return { network: 'Base Sepolia (testnet) for the agent\'s credits', limit: BOX_RUNS_PER_DAY, used: d.runs, left: Math.max(0, BOX_RUNS_PER_DAY - d.runs), perVisitor: BOX_RUNS_PER_CALLER,
      canRun: !why, ...(why ? { why } : {}), signer: this.o.signer(), nextAt: this.o.nextAt?.(), ...(this.o.every ? { every: this.o.every() } : {}), records: BOX_MOMENTS.map((_, i) => this.record(i) ?? null) };
  }

  /** Runs one moment and answers when it ends: the new record, or why not with the last real record of that moment. */
  async run(moment: number, caller: string): Promise<{ status: number; body: object }> {
    const earlier = () => this.record(moment) ?? null;
    const why = this.why();
    if (why === 'not_set_up') return { status: 503, body: { error: 'The example agent is not set up yet.', why, record: earlier() } };
    if (why === 'running') return { status: 409, body: { error: "Another visitor's run is going on right now.", why, record: earlier() } };
    if (why === 'daily_limit') return { status: 429, body: { error: `Today's ${BOX_RUNS_PER_DAY} live runs are used up.`, why, record: earlier() } };
    const d = this.day();
    if (this.callers.day !== d.day) this.callers = { day: d.day, n: new Map() };
    if ((this.callers.n.get(caller) ?? 0) >= BOX_RUNS_PER_CALLER) return { status: 429, body: { error: `You started ${BOX_RUNS_PER_CALLER} live runs today; others get a turn too.`, why: 'caller_limit', record: earlier() } };
    this.callers.n.set(caller, (this.callers.n.get(caller) ?? 0) + 1);
    const id = d.total + 1;
    writeJson(this.f('day.json'), { day: d.day, runs: d.runs + 1, total: id });
    this.running = true;
    const model = this.o.model ?? 'Qwen/Qwen3.6-35B-A3B-FP8';
    const t0 = this.now();
    try {
      const out = await this.spawnAgent(moment, model);
      const rc = out?.ok === true ? out.receipt : undefined;
      if (!isReceipt(rc) || !rc.salt || !rc.content) {
        this.log(id, moment, model, `failed: ${String(out?.why ?? 'no record').slice(0, 120)}`);
        return { status: 502, body: { error: typeof out?.why === 'string' ? out.why.slice(0, 200) : 'The agent gave no record.', why: 'failed', record: earlier() } };
      }
      const rec: BoxRecord = { id, moment, at: new Date(this.now()).toISOString(), model: String(rc.core.model), ms: Number.isFinite(out.ms) ? Math.round(out.ms) : this.now() - t0, receipt: rc };
      writeJson(this.f(`moment-${moment}.json`), rec);
      this.log(id, moment, model, 'ok, answered with a receipt');
      return { status: 200, body: { record: rec } };
    } finally { this.running = false; }
  }

  private spawnAgent(moment: number, model: string): Promise<any> {
    const env: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp', R0_DEMO_KEY: readKey(this.o.keyFile)!, R0_BOX_MOMENT: String(moment), R0_DEMO_MODEL: model,
      R0_LIVE_COUNTER: this.f('live.json'), R0_LIVE_LIMIT: String(BOX_RUNS_PER_DAY), ...(this.o.api ? { R0_API: this.o.api } : {}), ...(this.o.rpc ? { R0_RPC_BASE_SEPOLIA: this.o.rpc } : {}) };
    return new Promise((resolve) => {
      let child: ReturnType<NonNullable<BoxDemoOpts['spawn']>>;
      try { child = (this.o.spawn ?? ((c, a, o) => nodeSpawn(c, a, { env: o.env, stdio: ['ignore', 'pipe', 'ignore'] })))(process.execPath, [this.o.script], { env }); }
      catch { resolve({ ok: false, why: 'The example agent could not start.' }); return; }
      let buf = '', done = false;
      const end = (v: any) => { if (done) return; done = true; clearTimeout(timer); resolve(v); };
      const timer = setTimeout(() => { child.kill('SIGKILL'); end({ ok: false, why: 'It took longer than 45 seconds and was stopped.' }); }, BOX_TIMEOUT_MS);
      timer.unref?.();
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (c: string) => { buf += c; if (buf.length > MAX_OUT) { child.kill('SIGKILL'); end({ ok: false, why: 'The agent said too much.' }); } });
      child.on('error', () => end({ ok: false, why: 'The example agent could not start.' }));
      child.on('close', () => { const line = buf.split('\n').find((l) => l.trim()); try { end(JSON.parse(line ?? '')); } catch { end({ ok: false, why: 'The example agent stopped without saying why.' }); } });
    });
  }

  private log(id: number, moment: number, model: string, what: string) {
    if (!this.o.progressFile) return;
    try { fs.appendFileSync(this.o.progressFile, `- ${new Date(this.now()).toISOString().slice(0, 16).replace('T', ' ')} UTC: live request, blackbox page run ${id} (moment ${moment + 1}, ${this.day().runs}/${BOX_RUNS_PER_DAY} today): ${model}, ${what}\n`); } catch { /* best effort */ }
  }

  routes(): Record<string, Handler> {
    const cors = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
    return {
      // BOX-base: the page looks again every 10 s while a record waits for Base; an unchanged state answers 304.
      'GET /v1/demo/box': async (r: Req) => {
        const body = JSON.stringify(this.state());
        const tag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`;
        const h = { ...cors, 'cache-control': 'no-cache', etag: tag, 'access-control-expose-headers': 'etag' };
        if (r.headers?.['if-none-match'] === tag) return { status: 304, headers: h };
        return { status: 200, body: new TextEncoder().encode(body), headers: { 'content-type': 'application/json', ...h } };
      },
      'POST /v1/demo/box/run': async (r: Req) => {
        if (r.body.length) return json(400, { error: 'This takes no text: pick a moment by its number.' }, cors);
        const m = Number(r.query.get('moment'));
        if (!/^\d$/.test(r.query.get('moment') ?? '') || !BOX_MOMENTS[m]) return json(400, { error: `moment must be a number from 0 to ${BOX_MOMENTS.length - 1}.` }, cors);
        const s = await this.run(m, r.ip ?? 'unknown');
        return json(s.status, s.body, cors);
      },
    };
  }
}
