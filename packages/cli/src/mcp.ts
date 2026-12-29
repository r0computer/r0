// W6b: r0 as an MCP server (Model Context Protocol, stdio). `r0 mcp` runs on the user's own machine, started by an
// MCP client (Claude Desktop, Cursor, ...). Every tool runs r0's client SDK here: r0_chat checks the model's enclave
// and r0's public key log, encrypts the conversation to the enclave's key and sends it through the OHTTP relay, so
// r0's servers never see it in readable form; the answer comes back with an r0 receipt. Payment: blind credits from
// x402 (Base Sepolia test USDC, from the agent's own key) or the public free tier, exactly as `r0 serve` (W6).
// Protocol: JSON-RPC 2.0, one message per line on stdin/stdout. Nothing else is ever written to stdout.
import { stallFetch } from './stallFetch.ts';
import type { ChatMessage } from '../../attest/src/client.ts';
import { chat, sendable, verifyEnclave, verifyReceiptFile, DEFAULT_API, type Options } from './sdk.ts';
import type { TokenSource } from './agent.ts';
import { freeUsedUp } from './agent.ts';

export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const MAX_LINE = 4_000_000;
const MAX_MESSAGES = 200;

export interface McpOptions extends Options { tokens?: TokenSource; strict?: boolean; version?: string; log?: (line: string) => void;
  /** M1: the remote server at mcp.r0.computer. The checks and the encryption run on r0's server, not the user's machine,
   *  so every text that says "this computer" says so instead, and answers carry REMOTE_LABEL. */
  remote?: boolean;
  /** NIGHT-4e: docs page the free-tier-used-up error points to (set by `r0 mcp`) */
  freeHint?: string }

export const REMOTE_LABEL = "Checks run on r0's server. For checks on your own machine, use the local version.";

type Json = Record<string, any>;
const text = (t: string) => ({ type: 'text', text: t });
const toolError = (t: string) => ({ content: [text(t)], isError: true });

export const TOOLS = [
  {
    name: 'r0_chat',
    title: 'Ask an open model in verified hardware',
    description: "Sends a question (or a whole conversation) to an open AI model through r0. Before sending, this computer checks the model's hardware enclave (Intel TDX or AMD SEV-SNP, and NVIDIA GPU attestation) and encrypts the text to a key inside that enclave; r0's servers and the provider's staff cannot read it. Refuses to send if a check fails. Returns the answer and an r0 receipt that anyone can check later with r0_verify_receipt.",
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The question. Give this or messages.' },
        messages: { type: 'array', description: 'A conversation instead of one question: [{role: "system"|"user"|"assistant", content: string}]', items: { type: 'object', properties: { role: { type: 'string', enum: ['system', 'user', 'assistant'] }, content: { type: 'string' } }, required: ['role', 'content'] } },
        model: { type: 'string', description: 'A model id from r0_models. Default: the cheapest verified model.' },
        max_tokens: { type: 'integer', minimum: 1, description: 'Longest answer, in tokens.' },
      },
    },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  {
    name: 'r0_models',
    title: "List r0's verified models",
    description: "Lists the open models r0 offers right now. A model is listed only after r0's own attestation check passed; r0_chat checks it again on this computer before every call.",
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'r0_verify_enclave',
    title: "Check a model's enclave",
    description: "Asks the model's enclave for a fresh hardware report (with a random number from this computer) and checks it here: chip maker and NVIDIA signatures, boot measurements, debug mode off, and that the encryption key belongs to that enclave. Returns each check's result.",
    inputSchema: { type: 'object', properties: { model: { type: 'string', description: 'A model id from r0_models.' } }, required: ['model'] },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'r0_verify_receipt',
    title: 'Check an r0 receipt',
    description: "Checks an r0 answer receipt: r0's signature (classic and post-quantum), the conversation hash, the key log entry and, when anchored, the onchain record on Base (Base Sepolia for receipts anchored until 2026-12-21).",
    inputSchema: { type: 'object', properties: { receipt: { description: 'The receipt object (or its JSON text) from r0_chat or the app.' } }, required: ['receipt'] },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
];

function cleanMessages(x: unknown): ChatMessage[] | string {
  if (!Array.isArray(x) || !x.length) return 'messages must be a non-empty array';
  if (x.length > MAX_MESSAGES) return `at most ${MAX_MESSAGES} messages`;
  const out: ChatMessage[] = [];
  for (const m of x as any[]) {
    if (!m || !['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string') return 'each message needs role system, user or assistant and text content';
    out.push({ role: m.role, content: m.content });
  }
  return out;
}

const checkLines = (checks: { status: string; label: string; detail?: string }[]) =>
  checks.map((c) => `${c.status === 'pass' ? 'PASS' : c.status === 'fail' ? 'FAIL' : c.status === 'warn' ? 'NOTE' : c.status.toUpperCase()}  ${c.label}${c.status !== 'pass' && c.detail ? `: ${c.detail}` : ''}`).join('\n');

const REMOTE_TEXT: Record<string, string> = {
  r0_chat: "Sends a question (or a whole conversation) to an open AI model through r0. r0's server first checks the model's hardware enclave (Intel TDX or AMD SEV-SNP, and NVIDIA GPU attestation), then encrypts the text to a key inside that enclave; the provider's staff cannot read it. This is the remote version: r0's server receives the text in readable form to do this. Refuses to send if a check fails. Returns the answer and an r0 receipt. " + REMOTE_LABEL,
  r0_models: "Lists the open models r0 offers right now. A model is listed only after r0's own attestation check passed; r0_chat checks it again before every call. " + REMOTE_LABEL,
  r0_verify_enclave: "Asks the model's enclave for a fresh hardware report (with a random number) and checks it: chip maker and NVIDIA signatures, boot measurements, debug mode off, and that the encryption key belongs to that enclave. Returns each check's result. " + REMOTE_LABEL,
};
/** The tool list as this server describes it. */
export const toolsFor = (remote?: boolean) => (remote ? TOOLS.map((t) => (REMOTE_TEXT[t.name] ? { ...t, description: REMOTE_TEXT[t.name] } : t)) : TOOLS);

/** One tool call. Errors a model can act on come back as tool results with isError, not as protocol errors. */
export async function callTool(o: McpOptions, name: string, args: Json = {}): Promise<Json> {
  const { tokens: pool, strict, log: _l, version: _v, remote, ...given } = o;
  // NIGHT-48c: a silent connection ends with a plain sentence instead of a tool call that never returns
  const base = { ...given, fetchImpl: stallFetch(o.fetchImpl ?? ((i: RequestInfo | URL, init?: RequestInit) => fetch(i, init))) };
  if (name === 'r0_models') {
    const cfg: any = await (await base.fetchImpl((o.api ?? DEFAULT_API) + '/config')).json();
    const models = (cfg.models ?? []).map((m: any) => ({ id: m.id, name: m.name ?? m.id, provider: m.provider, credits: m.credits, images: !!m.images, here: sendable(m) }));
    const lines = models.map((m: any) => `${m.id}  ${m.name} (${m.provider}), ${m.credits ?? 1} credit${m.credits === 1 ? '' : 's'} a message${m.images ? ', reads images in the app' : ''}${m.here ? '' : ' [needs a newer r0 command line]'}`);
    return { content: [text(lines.length ? lines.join('\n') : 'No model is offered right now.')], structuredContent: { models } };
  }
  if (name === 'r0_verify_enclave') {
    if (typeof args.model !== 'string' || !args.model) return toolError('model is required (an id from r0_models)');
    const v = await verifyEnclave({ ...base, model: args.model });
    const head = v.state === 'verified' ? 'Verified' : v.state === 'degraded' ? 'Partly verified' : v.state === 'failed' ? 'NOT verified' : v.state;
    return { content: [text(`${head}: ${args.model}${v.provider ? ` at ${v.provider}` : ''}\n${checkLines(v.checks)}`)], structuredContent: { state: v.state, provider: v.provider, measurement: v.identity?.measurement, checks: v.checks.map((c) => ({ status: c.status, label: c.label, ...(c.detail ? { detail: c.detail } : {}) })) }, ...(v.state === 'failed' ? { isError: true } : {}) };
  }
  if (name === 'r0_verify_receipt') {
    let r = args.receipt;
    if (typeof r === 'string') { try { r = JSON.parse(r); } catch { return toolError('receipt is not valid JSON'); } }
    if (!r || typeof r !== 'object') return toolError('receipt must be an object or its JSON text');
    const res = await verifyReceiptFile(r as any, base);
    return { content: [text(`${res.ok ? 'Receipt checks out' : 'Receipt does NOT check out'}\n${checkLines(res.checks)}`)], structuredContent: { ok: res.ok, checks: res.checks.map((c) => ({ status: c.status, label: c.label, ...(c.detail ? { detail: c.detail } : {}) })), ...(res.explorer ? { explorer: res.explorer } : {}) }, ...(res.ok ? {} : { isError: true }) };
  }
  if (name === 'r0_chat') {
    let messages: ChatMessage[] | undefined;
    if (args.messages !== undefined) { const m = cleanMessages(args.messages); if (typeof m === 'string') return toolError(m); messages = m; }
    else if (typeof args.question !== 'string' || !args.question.trim()) return toolError('give question (text) or messages');
    if (args.max_tokens !== undefined && !(Number.isInteger(args.max_tokens) && args.max_tokens > 0)) return toolError('max_tokens must be a positive whole number');
    const res = await chat({ ...base, model: typeof args.model === 'string' && args.model ? args.model : undefined, ...(messages ? { messages } : { question: args.question }), maxTokens: args.max_tokens, strict, ...(pool ? { tokens: (n: number) => pool.take(n), onUnanswered: (t: string[], e: unknown) => pool.failed?.(t, e) } : {}) });
    if (!res.sent) {
      const failed = res.checks.filter((c) => c.status === 'fail').map((c) => c.label);
      return toolError(`Not sent: ${(res as any).strict ?? (failed.length ? 'failed checks: ' + failed.join('; ') : 'the check did not pass')}. ${remote ? 'Nothing was sent to the model.' : 'Nothing left this computer in readable form.'}`);
    }
    const v = { state: res.verification.state, provider: res.verification.provider, measurement: res.verification.identity?.measurement };
    return {
      content: [text(res.answer), text(`r0: ${res.model}, ${v.state === 'verified' ? 'verified' : v.state === 'degraded' ? 'partly verified' : v.state} enclave${v.provider ? ` at ${v.provider}` : ''}.${remote ? ' ' + REMOTE_LABEL : ''}${res.receipt ? ` Receipt:\n${JSON.stringify(res.receipt)}` : ''}`)],
      structuredContent: { answer: res.answer, model: res.model, verification: v, ...(res.receipt ? { receipt: res.receipt } : {}), ...(res.usage ? { usage: res.usage } : {}) },
    };
  }
  return toolError(`unknown tool: ${name}`);
}

/** Handles one JSON-RPC message; returns the reply, or undefined for notifications. */
export function mcpHandler(o: McpOptions) {
  const log = o.log ?? (() => {});
  return async (msg: any): Promise<Json | undefined> => {
    const isReq = msg && typeof msg === 'object' && msg.jsonrpc === '2.0' && typeof msg.method === 'string' && (typeof msg.id === 'string' || typeof msg.id === 'number');
    if (msg && typeof msg === 'object' && msg.jsonrpc === '2.0' && typeof msg.method === 'string' && msg.id === undefined) return undefined; // notification
    if (!isReq) return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'invalid request' } };
    const ok = (result: Json) => ({ jsonrpc: '2.0', id: msg.id, result });
    const bad = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
    switch (msg.method) {
      case 'initialize': {
        const asked = msg.params?.protocolVersion;
        return ok({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'r0', title: 'r0: verifiable privacy for AI', version: o.version ?? '0' },
          instructions: o.remote
            ? "Use r0_chat to ask an open model whose hardware enclave r0's server checks before anything is sent; the text is encrypted to that enclave. Use r0_models to see the models, r0_verify_enclave to show the checks, r0_verify_receipt to check a receipt. " + REMOTE_LABEL
            : "Use r0_chat to ask an open model whose hardware enclave is checked on this computer before anything is sent; the text is encrypted to that enclave. Use r0_models to see the models, r0_verify_enclave to show the checks, r0_verify_receipt to check a receipt.",
        });
      }
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools: toolsFor(o.remote) });
      case 'tools/call': {
        const name = msg.params?.name;
        if (typeof name !== 'string' || !TOOLS.some((t) => t.name === name)) return bad(-32602, `unknown tool: ${String(name).slice(0, 60)}`);
        const t0 = Date.now();
        try {
          const r = await callTool(o, name, msg.params?.arguments ?? {});
          log(`${name} ${r.isError ? 'error' : 'ok'} ms=${Date.now() - t0}${name === 'r0_chat' ? ` credits_left=${o.tokens?.left() ?? 'free'}` : ''}`);
          return ok(r);
        } catch (e: any) {
          log(`${name} failed: ${e?.message ?? e}`);
          return ok(toolError(`r0 could not do this: ${freeUsedUp(String(e?.message ?? e), !o.tokens && !o.remote, o.freeHint)}`));
        }
      }
      default: return bad(-32601, `method not found: ${String(msg.method).slice(0, 60)}`);
    }
  };
}

/** Runs the stdio transport until stdin closes. Requests are handled concurrently; replies keep JSON-RPC ids. */
export async function runMcp(o: McpOptions, input: NodeJS.ReadableStream = process.stdin, write: (s: string) => void = (s) => process.stdout.write(s)): Promise<void> {
  const handle = mcpHandler(o);
  let buf = '';
  const pending = new Set<Promise<void>>();
  const one = (line: string) => {
    if (!line.trim()) return;
    let msg: any;
    try { msg = JSON.parse(line); } catch { write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }) + '\n'); return; }
    const p = handle(msg).then((r) => { if (r) write(JSON.stringify(r) + '\n'); }).finally(() => pending.delete(p));
    pending.add(p);
  };
  const dec = new TextDecoder(); // a character can be split between two chunks
  for await (const chunk of input as AsyncIterable<Buffer | string>) {
    buf += typeof chunk === 'string' ? chunk : dec.decode(chunk, { stream: true });
    if (buf.length > MAX_LINE && !buf.includes('\n')) { buf = ''; write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'message too large' } }) + '\n'); continue; }
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); one(line); }
  }
  if (buf.trim()) one(buf);
  await Promise.all([...pending]);
}
