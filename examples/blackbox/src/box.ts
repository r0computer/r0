// blackbox: a flight recorder for AI agents. Which model answered, when, what it was told and what it said, from the
// receipts `r0 endpoint` keeps in ~/.r0/receipts.jsonl. The readable text stays on this computer (each receipt line
// holds the conversation and its salt); what leaves it is a proof link that holds hashes only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Receipt } from '../../../packages/attest/src/receipt.ts';
import { checkAnchor, anchorWords, directRpc, explorerTx, chainText, BASE_MAINNET, type AnchorOutcome } from '../../../packages/attest/src/anchorCheck.ts';
import { receiptLink } from '../../../packages/attest/src/receiptLink.ts';
import { isReceipt } from '../../../packages/attest/src/receiptCheck.ts';

export const DEFAULT_API = 'https://app.r0.computer/api';
export const receiptsFile = (home = os.homedir()) => path.join(home, '.r0', 'receipts.jsonl');

export interface Entry {
  /** 1-based line number in the file: the number `show` takes */ n: number;
  at: string;
  model: string;
  receipt?: Receipt;
  /** why this line is not an answer receipt */ broken?: string;
}

/** Every line of the receipts file, in the order written. A line that is not a receipt stays, marked, so numbers hold. */
export function readEntries(file: string): Entry[] {
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e: any) { if (e?.code === 'ENOENT') return []; throw e; }
  const out: Entry[] = [];
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    let j: any;
    try { j = JSON.parse(line); } catch { out.push({ n: i + 1, at: '', model: '', broken: 'not readable (cut or changed)' }); return; }
    const r = j?.receipt;
    if (!isReceipt(r) || (r.core as any).kind !== 'r0-answer-receipt') { out.push({ n: i + 1, at: String(j?.at ?? ''), model: String(j?.model ?? ''), broken: 'not an r0 answer receipt' }); return; }
    out.push({ n: i + 1, at: String(j.at ?? r.core.answeredAt), model: String(r.core.model), receipt: r });
  });
  return out;
}

type Msg = { role: string; content: string };
const messages = (r: Receipt): Msg[] => (Array.isArray(r.content?.messages) ? r.content!.messages : []) as Msg[];

const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
export const short = (s: string, n = 100) => { const f = flat(s); return f.length > n ? f.slice(0, n - 1) + '…' : f; };

/** Tool calls and results as the receipt keeps them (toolCalls.ts: "[tool calls] <json>", "[tool result ID] <text>"),
 *  in plain words: "calls get_price({"symbol":"ETH"})". */
export function readable(text: string): string {
  return text.replace(/\[tool calls\] (\[.*\])\s*$/s, (all, json) => {
    try {
      const calls = JSON.parse(json) as { function?: { name?: string; arguments?: string } }[];
      return calls.map((c) => `calls ${c.function?.name ?? '?'}(${c.function?.arguments ?? ''})`).join('; ');
    } catch { return all; }
  }).replace(/^\[tool result ([^\]]*)\] /, '(tool result) ');
}

/** What the agent last sent before this answer: the newest user message (a tool result is one too). */
export function asked(r: Receipt): string {
  const m = messages(r);
  for (let i = m.length - 1; i >= 0; i--) if (m[i].role === 'user') return readable(m[i].content);
  return r.content ? '(no question in this receipt)' : '(the text was not kept: this receipt has hashes only)';
}
export function answered(r: Receipt): string {
  if (!r.content) return '(the text was not kept: this receipt has hashes only)';
  const a = readable(r.content.answer ?? '').trim();
  if (a) return a;
  return r.content.reasoning ? '(no answer text: the model spent its token limit on reasoning; the reasoning is in show N)' : '(empty answer)';
}
export const told = (r: Receipt): Msg[] => messages(r).map((m) => ({ role: m.role, content: m.role === 'system' && m.content.startsWith('[tools] ') ? `(tools offered) ${m.content.slice(8)}` : readable(m.content) }));

export const when = (iso: string) => (/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(iso) ? iso.slice(0, 16).replace('T', ' ') + ' UTC' : iso || '?');

/** A fetch that answers the same GET or JSON-RPC read once per run: a box of 500 receipts reads r0's batch list and each
 *  batch root once, not 500 times. */
export function onceFetch(f: typeof fetch = fetch): typeof fetch {
  const seen = new Map<string, Promise<{ status: number; type: string; body: string }>>();
  return (async (url: any, init?: any) => {
    const key = `${init?.method ?? 'GET'} ${String(url)} ${typeof init?.body === 'string' ? init.body : ''}`;
    let p = seen.get(key);
    if (!p) {
      p = f(url, init).then(async (res) => ({ status: res.status, type: res.headers.get('content-type') ?? '', body: await res.text() }));
      seen.set(key, p);
      p.catch(() => seen.delete(key));
    }
    const v = await p;
    return new Response(v.body, { status: v.status, headers: { 'content-type': v.type } });
  }) as typeof fetch;
}

export interface Net { api: string; fetchImpl: typeof fetch; rpc?: string; rpcBase?: string }
export const net = (o: Partial<Net> = {}): Net => ({ api: o.api ?? DEFAULT_API, fetchImpl: onceFetch(o.fetchImpl ?? fetch), rpc: o.rpc, rpcBase: o.rpcBase });

/** Is it on Base? r0's batch list says where to look; the root is read from the contract itself. */
export async function onBase(r: Receipt, n: Net): Promise<AnchorOutcome> {
  const f = n.fetchImpl;
  const sepolia = directRpc(n.rpc ?? 'https://sepolia.base.org', f), mainnet = directRpc(n.rpcBase ?? 'https://mainnet.base.org', f);
  try {
    return await checkAnchor(r, {
      rpc: (m, p, id) => (id === BASE_MAINNET ? mainnet : sepolia)(m, p),
      list: async (id) => { const res = await f(`${n.api}/receipts/batches?chain=${id}`); if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); },
    });
  } catch (e: any) { return { state: 'unknown', why: String(e?.message ?? e).slice(0, 100) }; }
}

/** One line for the list: "yes, ..." / "not yet, ..." / why it could not be told. */
export function baseWords(o: AnchorOutcome): string {
  switch (o.state) {
    case 'anchored': return `yes, ${o.batch !== undefined ? `batch ${o.batch}, ` : ''}${when(new Date(o.time * 1000).toISOString())}${o.chainId !== BASE_MAINNET ? ` (${chainText(o.chainId)})` : ''}`;
    case 'pending': return `not yet (r0 anchors about once an hour; next batch in about ${o.minutes} min)`;
    case 'mismatch': return `NO: ${o.why}`;
    default: return `could not tell: ${anchorWords(o).text.split('. ')[0]}`;
  }
}

export const proofLink = (r: Receipt) => receiptLink(r);
export const txLink = (o: AnchorOutcome) => (o.state === 'anchored' && o.proof.tx ? explorerTx(o.chainId, o.proof.tx) : undefined);
