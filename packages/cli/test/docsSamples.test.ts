// X3-docs: every JavaScript sample of docs.r0.computer/build runs as printed, against the real gateway code with the
// simulated enclave. A sample without `new R0(` continues the quick start, as the page says. Only three things are
// swapped in: where the client talks to, where it keeps credits, and the folder files are written to.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as accounts from 'viem/accounts';
import { R0, R0Error } from '../src/client.ts';
import { createApp } from '../../gateway/src/app.ts';
import { MockUpstream } from '../../gateway/src/upstream/mock.ts';
import { CreditIssuer } from '../../gateway/src/credits.ts';
import { loadOrCreateGatewayKey, gatewayKeys } from '../../gateway/src/ohttpLayer.ts';
import { KeyLog } from '../../gateway/src/keyLog.ts';
import { setLogSink } from '../../gateway/src/log.ts';
import { ReceiptBook } from '../../gateway/src/receipts.ts';
import { createPayments } from '../../gateway/src/x402.ts';
import { randomBytes, bytesToHex } from '../../attest/src/bytes.ts';
import { inProcessFetch } from '../../gateway/test/helpers.ts';

vi.setConfig({ testTimeout: 20_000 });
const PAGE = path.join(os.homedir(), 'work/site/docs-src/pages/14-build.md');
const API = 'http://gw/api', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0docs-'));
let f: typeof fetch, bought = 0;

const blocks = (text: string) => [...text.matchAll(/^```\n([\s\S]*?)^```$/gm)].map((m) => m[1]).filter((b) => /\br0\.|\bimport /.test(b));
/** Runs samples as one program and returns what it printed. */
async function run(...parts: string[]): Promise<string> {
  const out: string[] = [], at = (p: string) => path.join(dir, p), left: string[] = [];
  const mods: Record<string, unknown> = {
    'node:fs': { default: { readFileSync: (p: string, e: any) => fs.readFileSync(at(p), e), writeFileSync: (p: string, d: string, o: any) => fs.writeFileSync(at(p), d, o), appendFileSync: (p: string, d: string, o: any) => fs.appendFileSync(at(p), d, o) } },
    'viem/accounts': accounts,
    '@r0computer/sdk': { R0Error, R0: class extends R0 { constructor(o: any) { super({ ...o, api: API, fetchImpl: f, ...(o.privateKey ? { creditsFile: at('credits.json') } : {}) }); } } },
  };
  const code = parts.join('\n').replace(/^import (?:(\w+)|(\{[^}]+\})) from '([^']+)';$/gm, (_, def, named, m) => {
    if (!mods[m]) left.push(m);
    return def ? `const ${def} = mods['${m}'].default;` : `const ${named} = mods['${m}'];`;
  });
  expect(left).toEqual([]); expect(code).not.toMatch(/^import /m);
  const AsyncFunction = (async () => {}).constructor as any;
  await new AsyncFunction('mods', 'console', 'process', code)(mods, { log: (...a: unknown[]) => out.push(a.join(' ') + '\n') }, { stdout: { write: (t: string) => out.push(t) } });
  return out.join('');
}

describe.skipIf(!fs.existsSync(PAGE))('X3-docs: the samples of the Build with r0 page run', () => {
  let all: string[], quick: string;
  const find = (re: RegExp) => { const hit = all.filter((b) => re.test(b)); expect(hit).toHaveLength(1); return hit[0]; };
  beforeAll(async () => {
    setLogSink(() => {});
    all = blocks(fs.readFileSync(PAGE, 'utf8')); quick = find(/free: true/);
    const book = new ReceiptBook(fs.mkdtempSync(path.join(os.tmpdir(), 'r0docs-book-')), ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32)));
    const issuer = await CreditIssuer.create(), gk = await loadOrCreateGatewayKey();
    const keylog = new KeyLog(path.join(dir, 'keylog.json'), { address: book.signer, sign: (m) => book.signText(m) });
    for (const k of gatewayKeys(gk)) keylog.add('ohttp-key', bytesToHex(k.config));
    keylog.add('credit-issuer-key', issuer.publicKeyB64); keylog.add('receipt-signer', book.signer); keylog.add('receipt-pq-key', book.pqKeyId);
    const facilitator = {
      async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} } as any; },
      async verify(p: any) { return { isValid: true, payer: p?.payload?.authorization?.from } as any; },
      async settle() { bought++; return { success: true, transaction: '0xtx', network: 'eip155:84532' } as any; },
    };
    const pay = createPayments(issuer, { payTo: '0x' + '11'.repeat(20), network: 'eip155:84532', facilitator: facilitator as any });
    const app = createApp({ upstream: await MockUpstream.create(0), issuer, gatewayKey: gk, freeCreditsPerDay: 50, relayLimitPerMin: 1000, maxBody: 1_500_000,
      extraRoutes: { ...book.routes(), ...keylog.routes(), ...pay.routes }, publicConfig: () => ({ receiptSigner: book.signer, receiptPqKeyId: book.pqKeyId }) } as any);
    f = inProcessFetch(app.handle, 'docs-reader');
  });

  it('quick start, then the receipt', async () => {
    expect(quick.trim().split('\n').length).toBeLessThanOrEqual(10);
    const out = await run(quick, find(/receipts\.verify/));
    expect(out).toMatch(/0x[0-9a-f]{64}/); expect(out).toMatch(/^pass Receipt fields are unchanged/m); expect(out).not.toMatch(/^fail /m);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'receipt.json'), 'utf8')).receiptHash).toMatch(/^0x/);
  });
  it('the quick start on api.r0.computer (X3-home): six lines that run', async () => {
    const home = fs.readFileSync(new URL('../../apihome/index.html', import.meta.url), 'utf8'), code = /<code id="sample">([\s\S]*?)<\/code>/.exec(home)![1];
    expect(code.split('\n')).toHaveLength(6); expect(code).not.toMatch(/[<&]/);
    expect((await run(code)).trim().length).toBeGreaterThan(3);
  });
  it('streaming, the model list and errors', async () => {
    expect(await run(quick, find(/stream: true/))).toMatch(/\S{3,}[\s\S]*0x[0-9a-f]{64}\n$/);
    const models = await run(quick, find(/models\.list/));
    expect(models).toMatch(/ \d+ credits/); expect(models).toMatch(/pass /);
    expect(await run(quick, find(/instanceof R0Error/))).toMatch(/invalid_request_error messages is empty: give at least one, such as \[\{ "role": "user", "content": "Hello" \}\]\n$/);
  });
  it('a tool call and its result', async () => {
    expect(await run(quick, find(/tool_call_id/))).toMatch(/The tool said: Order Where is order 7\?: shipped on Monday\n$/); // the simulated model passes the question on as q
  });
  it('the agent makes a wallet, buys one pack and answers every mail', async () => {
    const wallet = find(/generatePrivateKey\(\)/), address = await run(wallet);
    expect(address).toMatch(/^0x[0-9a-fA-F]{40}\n$/); expect(fs.statSync(path.join(dir, 'wallet.key')).mode & 0o777).toBe(0o600);
    await expect(run(wallet)).rejects.toThrow(/EEXIST/); // a second run keeps the first key
    const out = await run(find(/readFileSync\('wallet\.key'/));
    expect(out.match(/<-/g)).toHaveLength(2); expect(bought).toBe(1);
    expect(fs.readFileSync(path.join(dir, 'receipts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).receiptHash)).toHaveLength(2);
  });
  it('NIGHT-4o: the npm README samples run as printed (quick start, streaming, errors); only the paid-job fragments are left out', async () => {
    const readme = fs.readFileSync(new URL('../sdk/README.md', import.meta.url), 'utf8');
    const js = [...readme.matchAll(/^```js\n([\s\S]*?)^```$/gm)].map((m) => m[1]);
    const paid = js.filter((b) => /r0\.paid\./.test(b)), rest = js.filter((b) => !paid.includes(b));
    expect(paid).toHaveLength(1); expect(rest).toHaveLength(3);
    const [q, stream, errors] = rest;
    expect(q).toMatch(/free: true/); expect(stream).toMatch(/stream: true/); expect(errors).toMatch(/instanceof R0Error/);
    expect(await run(q)).toMatch(/\S{3,}[\s\S]*(verified|degraded|demo) 0x[0-9a-f]{64}\n$/);
    expect(await run(q, stream)).toMatch(/0x[0-9a-f]{64}\n\S/); // the streamed text follows the quick start's output
    expect(await run(q, errors)).toMatch(/invalid_request_error - messages is empty: give at least one, such as \[\{ "role": "user", "content": "Hello" \}\]\n$/);
  });
  it('no sample is left out', () => {
    const run = [/free: true/, /tool_call_id/, /receipts\.verify/, /stream: true/, /models\.list/, /instanceof R0Error/, /generatePrivateKey\(\)/, /readFileSync\('wallet\.key'/];
    const web = /creditsStore/; // the web page sample: tests/browser/webclient.mjs
    expect(all.filter((b) => !web.test(b) && !run.some((re) => re.test(b)))).toEqual([]);
  });
});
