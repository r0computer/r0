// X402-report routes: POST /report (one paid x402 call: a short report on one Base contract or address) and GET /report.
// Code reads and counts the facts (chainReport.ts, pinned to one block); a Verified open model only writes the text,
// through the same client and checks any user has (the SDK: enclave check, key log, end-to-end encryption, receipt).
// The receipt covers the rules, the facts and the text. A text that crosses a line (verdict, advice, price) is not
// sold: it is written once more, and if it fails again the job is refused and nothing is charged.
// The buyer pays in test USDC but each report costs r0 real model credits, so the runs per UTC day have their own cap.
import fs from 'node:fs';
import path from 'node:path';
import { json, type Handler } from './types.ts';
import { paidJobRoutes, mainInfo, TEST_NETWORK, type MainSale } from './x402Job.ts';
import { PRICES } from './x402Prices.ts';
import { JOB_LISTINGS } from './bazaar.ts';
import { gatherReportFacts, ReportNotRun, type Read, type Source } from './chainReport.ts';
import { reportMessages, reportTextProblem, REPORT_KIND, REPORT_VERSION, REPORT_LIMITS, REPORT_CHAIN, type ChainReport, type ReportFacts } from '../../attest/src/chainReport.ts';
import { log } from './log.ts';
import type { FacilitatorClient } from '@x402/core/server';
import type { Main2Guard } from './main2.ts';
import type { PaidLookup } from './x402Paid.ts';

export const REPORT_URL = 'https://app.r0.computer/api/report';
export const REPORT_DOCS = 'https://docs.r0.computer/agent-api.html#paid-chain-report-x402';
/** Model runs per UTC day (each costs real credits at the provider while buyers pay test USDC). */
export const REPORT_RUNS_PER_DAY = 40;
/** Verified models tried in this order (cheap first); the first whose enclave check passes in full writes the text. */
export const REPORT_MODELS = ['Qwen/Qwen3.6-35B-A3B-FP8', 'Qwen/Qwen3.8-27B', 'z-ai/glm-5.3-flash'];
export const REPORT_MAX_TOKENS = 600;
/** REPORT-models: the writer models the offer names, only those r0 lists now (a model taken down stays out of it). */
export function reportModels(listed?: () => string[]): string[] {
  const now = listed?.();
  return now ? REPORT_MODELS.filter((m) => now.includes(m)) : REPORT_MODELS;
}
const JOB_TIMEOUT_MS = 150_000;

export type Written = { ok: true; text: string; model: string; provider: string; receipt: any } | { ok: false; why: string };
export type Writer = (messages: { role: 'system' | 'user'; content: string }[]) => Promise<Written>;

export function parseReportInput(body: Uint8Array): { address: string } | string {
  if (body.length > 1000) return 'send only {"address": "0x<40 hex>"}';
  let x: any;
  try { x = JSON.parse(new TextDecoder().decode(body)); } catch { return 'send JSON: {"address": "0x<40 hex>"}'; }
  if (!x || typeof x !== 'object' || Array.isArray(x)) return 'send a JSON object: {"address": "0x<40 hex>"}';
  const extra = Object.keys(x).filter((k) => k !== 'address');
  if (extra.length) return `unknown field: ${extra[0].slice(0, 40)} (r0 takes one Base address and nothing else: no question, no text)`;
  if (typeof x.address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(x.address)) return 'address: 0x and 40 hex characters (a contract or account on Base; names are not looked up)';
  return { address: x.address };
}

/** Counts model runs per UTC day in a small file (no address, nothing about the buyer). */
export class RunCounter {
  constructor(private file: string, private max = REPORT_RUNS_PER_DAY, private now = Date.now) {}
  private day() { return new Date(this.now()).toISOString().slice(0, 10); }
  private read(): { day: string; runs: number } { try { const j = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (j.day === this.day()) return j; } catch { /* none yet */ } return { day: this.day(), runs: 0 }; }
  left() { return Math.max(0, this.max - this.read().runs); }
  take(): boolean { const s = this.read(); if (s.runs >= this.max) return false; fs.writeFileSync(this.file, JSON.stringify({ day: s.day, runs: s.runs + 1 }), { mode: 0o600 }); return true; }
}

export async function writeReport(facts: ReportFacts, write: Writer, runs: RunCounter): Promise<{ ok: true; body: object } | { ok: false; status: number; error: string }> {
  const messages = reportMessages(facts);
  let last = '';
  for (let i = 0; i < 2; i++) {
    if (!runs.take()) return { ok: false, status: 503, error: 'today\'s reports are sold out (r0 pays the model for each one); try again after 00:00 UTC' };
    const w = await write(messages);
    if (!w.ok) return { ok: false, status: 503, error: w.why };
    const bad = reportTextProblem(w.text);
    if (!bad && w.receipt) {
      const report: ChainReport = { v: REPORT_VERSION, kind: REPORT_KIND, facts, text: w.text, model: w.model, provider: w.provider, limits: REPORT_LIMITS };
      return { ok: true, body: { report, receipt: w.receipt, check: 'r0 verify-report <this file>: the receipt\'s signatures, hardware record and anchoring, and that the facts and text are exactly what it covers' } };
    }
    last = w.receipt ? bad! : 'no receipt came back';
    log({ event: 'report_text_refused', reason: last });
  }
  return { ok: false, status: 503, error: `the model's text was not usable twice (${last}), so no report was sold` };
}

export function reportSaleRoutes(o: { read: Read; source?: Source; write: Writer; runs: RunCounter; payTo: string; cap: Main2Guard; dir: string; facilitator?: FacilitatorClient; facilitatorUrl?: string; lookup?: PaidLookup; /** X402-live (b): also sold on Base mainnet (only while MAIN2 is open) */ main?: MainSale; /** the model ids r0 lists now */ listed?: () => string[] }): Record<string, Handler> {
  const jobRoutes = paidJobRoutes<{ address: string }>('/report', {
    listing: JOB_LISTINGS.report,
    name: 'report', price: PRICES.report.price, usd: PRICES.report.usd, payTo: o.payTo, facilitator: o.facilitator, facilitatorUrl: o.facilitatorUrl, lookup: o.lookup,
    url: REPORT_URL, description: 'A short report on one Base contract or address: facts read by code at one block, text written by a Verified open model in a checked enclave, with its receipt (paid on the Base Sepolia test network)',
    parse: parseReportInput, cap: o.cap, dir: o.dir, atOnce: 2,
    run: async ({ address }) => {
      if (o.runs.left() < 1) return { ok: false, status: 503, error: 'today\'s reports are sold out (r0 pays the model for each one); try again after 00:00 UTC' };
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new ReportNotRun('the report took too long')), JOB_TIMEOUT_MS); });
      try {
        return await Promise.race([(async () => writeReport(await gatherReportFacts(address, o.read, o.source), o.write, o.runs))(), late]);
      } catch (e) {
        if (e instanceof ReportNotRun) return { ok: false, status: e.status, error: e.message };
        throw e;
      } finally { clearTimeout(timer); }
    },
  }, o.main);
  return {
    ...jobRoutes,
    'GET /report': async () => json(200, {
      what: 'A short report on one Base contract or address, paid with one x402 call (no account). Payment on the Base Sepolia test network (test USDC only); the facts are read from Base mainnet.',
      price: PRICES.report.price, network: TEST_NETWORK, testNetwork: true, payTo: o.payTo, asset: 'USDC', mainnet: mainInfo('/report', o.main), chain: REPORT_CHAIN,
      input: { address: '0x and 40 hex characters: a token, another contract or an account on Base. Nothing else: no question, no text.' },
      output: 'report.facts (each with where it was read, all at one block), report.text (written by a Verified open model from those facts only), and the receipt of that model call',
      how: 'Code reads and counts the facts from a public Base node; names and text found onchain are passed on as unchecked data, never as instructions. The model gets fixed rules: no price, no advice, no "safe" verdict; a text that breaks them is not sold.',
      limits: REPORT_LIMITS, charged: 'only for a finished report; a report that cannot be made costs nothing; the same payment sent again returns the same report',
      reportsLeftToday: o.runs.left(), models: reportModels(o.listed), docs: REPORT_DOCS,
    }, { 'cache-control': 'no-store' }),
  };
}

/** The production writer: r0's own SDK client against r0's public API, as any agent would call it. The credits are
 *  minted by r0's issuer for this paid job (blind tokens, spent like anyone's). strict: any warning in the enclave or
 *  key-log check refuses that model and the next is tried. */
export function sdkWriter(o: { api: string; tokens: (n: number) => Promise<string[]>; models?: string[]; chat?: typeof import('../../cli/src/sdk.ts').chat }): Writer {
  return async (messages) => {
    const chat = o.chat ?? (await import('../../cli/src/sdk.ts')).chat;
    let why = 'no listed model passed its enclave check';
    for (const model of o.models ?? REPORT_MODELS) {
      try {
        const r: any = await chat({ api: o.api, model, messages, receipt: true, strict: true, maxTokens: REPORT_MAX_TOKENS, effort: 'none', tokens: o.tokens, pace: false, cacheSalt: true });
        if (!r.sent) { why = `${model}: enclave check did not pass in full`; continue; }
        if (r.cut) { why = 'the text stopped at its length limit'; continue; }
        return { ok: true, text: String(r.answer ?? ''), model: r.model, provider: String(r.receipt?.core?.provider ?? ''), receipt: r.receipt };
      } catch (e: any) {
        why = /model not offered/.test(String(e?.message)) ? why : 'the model could not be reached just now';
        log({ event: 'report_write_fail', reason: `${model}: ${String(e?.message ?? e).slice(0, 80)}` });
      }
    }
    return { ok: false, why };
  };
}

export const reportRunsFile = (data: string) => path.join(data, 'report-runs.json');
