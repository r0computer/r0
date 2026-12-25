// W6b: r0 as an MCP server (stdio). Runs against an in-process gateway with the mock upstream (no network).
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { mcpHandler, runMcp, TOOLS, PROTOCOL_VERSIONS } from '../src/mcp.ts';
import { createApp } from '../../gateway/src/app.ts';
import { MockUpstream } from '../../gateway/src/upstream/mock.ts';
import { CreditIssuer } from '../../gateway/src/credits.ts';
import { loadOrCreateGatewayKey, gatewayKeys } from '../../gateway/src/ohttpLayer.ts';
import { KeyLog } from '../../gateway/src/keyLog.ts';
import { setLogSink } from '../../gateway/src/log.ts';
import { ReceiptBook } from '../../gateway/src/receipts.ts';
import { randomBytes, bytesToHex } from '../../attest/src/bytes.ts';
import { inProcessFetch } from '../../gateway/test/helpers.ts';

const API = 'http://gw/api';
let f: typeof fetch;

beforeAll(async () => {
  setLogSink(() => {});
  const book = new ReceiptBook(fs.mkdtempSync(path.join(os.tmpdir(), 'r0mcp-book-')), ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32)));
  const issuer = await CreditIssuer.create();
  const gk = await loadOrCreateGatewayKey();
  const keylog = new KeyLog(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0mcp-kl-')), 'keylog.json'), { address: book.signer, sign: (m) => book.signText(m) });
  for (const k of gatewayKeys(gk)) keylog.add('ohttp-key', bytesToHex(k.config));
  keylog.add('credit-issuer-key', issuer.publicKeyB64);
  keylog.add('receipt-signer', book.signer);
  keylog.add('receipt-pq-key', book.pqKeyId);
  const app = createApp({ upstream: await MockUpstream.create(0), issuer, gatewayKey: gk, freeCreditsPerDay: 50, relayLimitPerMin: 1000, maxBody: 1_500_000,
    extraRoutes: { ...book.routes(), ...keylog.routes() }, publicConfig: () => ({ receiptSigner: book.signer, receiptPqKeyId: book.pqKeyId }) } as any);
  f = inProcessFetch(app.handle, 'mcp-machine');
});

const rpc = (id: number, method: string, params?: unknown) => ({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });

describe('W6b MCP server', () => {
  it('initializes, echoes a supported protocol version, lists four tools with schemas', async () => {
    const h = mcpHandler({ api: API, fetchImpl: f, version: '0.1.0' });
    const init: any = await h(rpc(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } }));
    expect(init.result.protocolVersion).toBe('2025-03-26');
    expect(init.result.capabilities.tools).toBeDefined();
    expect(init.result.serverInfo).toMatchObject({ name: 'r0', version: '0.1.0' });
    expect(((await h(rpc(2, 'initialize', { protocolVersion: '1999-01-01' }))) as any).result.protocolVersion).toBe(PROTOCOL_VERSIONS[0]);
    expect(await h({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeUndefined();
    const list: any = await h(rpc(3, 'tools/list'));
    expect(list.result.tools.map((t: any) => t.name)).toEqual(['r0_chat', 'r0_models', 'r0_verify_enclave', 'r0_verify_receipt']);
    for (const t of TOOLS) expect(t.inputSchema.type).toBe('object');
    expect(((await h(rpc(4, 'nope'))) as any).error.code).toBe(-32601);
    expect(((await h(rpc(5, 'tools/call', { name: 'rm_rf' }))) as any).error.code).toBe(-32602);
    expect(((await h({ id: 6 })) as any).error.code).toBe(-32600);
  });

  it('r0_models, r0_verify_enclave, then r0_chat answers with a receipt that r0_verify_receipt accepts', async () => {
    const h = mcpHandler({ api: API, fetchImpl: f });
    const models: any = (await h(rpc(1, 'tools/call', { name: 'r0_models', arguments: {} }))) as any;
    const id = models.result.structuredContent.models[0].id;
    expect(models.result.content[0].text).toContain(id);
    const v: any = await h(rpc(2, 'tools/call', { name: 'r0_verify_enclave', arguments: { model: id } }));
    expect(v.result.structuredContent.checks.length).toBeGreaterThan(0);
    const c: any = await h(rpc(3, 'tools/call', { name: 'r0_chat', arguments: { model: id, messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Say hello' }] } }));
    expect(c.result.isError).toBeUndefined();
    expect(c.result.content[0].text.length).toBeGreaterThan(0);
    const receipt = c.result.structuredContent.receipt;
    expect(receipt.core.kind).toBe('r0-answer-receipt');
    expect(c.result.content[1].text).toContain(receipt.receiptHash);
    const r: any = await h(rpc(4, 'tools/call', { name: 'r0_verify_receipt', arguments: { receipt: JSON.stringify(receipt) } }));
    const fails = r.result.structuredContent.checks.filter((x: any) => x.status === 'fail');
    expect(fails).toEqual([]);
    // a changed answer hash no longer checks out
    const bad: any = await h(rpc(5, 'tools/call', { name: 'r0_verify_receipt', arguments: { receipt: { ...receipt, core: { ...receipt.core, answerHash: '00'.repeat(32) } } } }));
    expect(bad.result.isError).toBe(true);
  }, 60_000);

  it('refuses bad input as tool errors, before anything is sent', async () => {
    const sent: string[] = [];
    const h = mcpHandler({ api: API, fetchImpl: (async (u: any, i?: any) => { sent.push(String(u)); return f(u, i); }) as typeof fetch });
    const call = async (args: unknown) => ((await h(rpc(1, 'tools/call', { name: 'r0_chat', arguments: args }))) as any).result;
    expect((await call({})).isError).toBe(true);
    expect((await call({ messages: [{ role: 'tool', content: 'x' }] })).content[0].text).toMatch(/role/);
    expect((await call({ question: 'hi', max_tokens: -1 })).isError).toBe(true);
    expect(sent).toEqual([]);
    expect((((await h(rpc(2, 'tools/call', { name: 'r0_verify_enclave', arguments: {} }))) as any).result.isError)).toBe(true);
    expect((((await h(rpc(3, 'tools/call', { name: 'r0_verify_receipt', arguments: { receipt: '{' } }))) as any).result.isError)).toBe(true);
  });

  it('stdio framing: one JSON message per line, replies keep ids, parse errors answered, notifications silent', async () => {
    const lines: string[] = [];
    const input = Readable.from([JSON.stringify(rpc(7, 'ping')) + '\n' + 'not json\n', JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n', JSON.stringify(rpc(8, 'tools/list'))]);
    await runMcp({ api: API, fetchImpl: f }, input, (s) => lines.push(s));
    const out = lines.map((l) => { expect(l.endsWith('\n')).toBe(true); return JSON.parse(l); });
    expect(out.find((m) => m.id === 7).result).toEqual({});
    expect(out.find((m) => m.id === null).error.code).toBe(-32700);
    expect(out.find((m) => m.id === 8).result.tools).toHaveLength(4);
    expect(out).toHaveLength(3);
  });
  it('keeps a character that arrives in two pieces', async () => {
    const raw = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'g\u00fcn\u20ac' }) + '\n'), lines: string[] = [];
    await runMcp({ api: API, fetchImpl: f }, Readable.from([...raw].map((b) => Buffer.from([b]))), (s) => lines.push(s));
    expect(JSON.parse(lines[0]).error.message).toContain('g\u00fcn\u20ac');
  });
});

describe('NIGHT-4e: free tier used up', () => {
  it('r0_chat on the free tier says how to go on; the remote server does not', async () => {
    const usedUp = ((u: any, i: any) => String(u).endsWith('/credits/free')
      ? Promise.resolve(Response.json({ error: "Today's free credits are used up. They reset at 00:00 UTC. You can also use a code or buy credits." }, { status: 429 }))
      : f(u, i)) as typeof fetch;
    const call = async (remote?: boolean) => {
      const r: any = await mcpHandler({ api: API, fetchImpl: usedUp, version: '0.1.0', remote, freeHint: 'mcp.html#without-npm' })(rpc(1, 'tools/call', { name: 'r0_chat', arguments: { question: 'hi' } }));
      return { isError: r.result.isError, text: r.result.content[0].text as string };
    };
    const local = await call();
    expect(local.isError).toBe(true);
    expect(local.text).toContain("Today's free credits are used up");
    expect(local.text).toContain('R0_CODE');
    expect(local.text).toContain('https://docs.r0.computer/mcp.html#without-npm');
    expect((await call(true)).text).not.toContain('R0_CODE');
  });
});
