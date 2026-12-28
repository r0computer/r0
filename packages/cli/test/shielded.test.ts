// S1-dev: Shielded models in the SDK and `r0 serve` (agentHandler). Only by name and with an invite code; personal data
// swapped on this computer before sending and put back in the answer; program tickets whose key is in r0's public key
// log; anything the route cannot take is refused before sending; never called verified.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { R0 } from '../src/client.ts';
import { shieldRequest, SHIELDED_LABEL } from '../src/shieldedClient.ts';
import { createApp } from '../../gateway/src/app.ts';
import { MockUpstream } from '../../gateway/src/upstream/mock.ts';
import { CreditIssuer } from '../../gateway/src/credits.ts';
import { loadOrCreateGatewayKey, gatewayKeys } from '../../gateway/src/ohttpLayer.ts';
import { KeyLog } from '../../gateway/src/keyLog.ts';
import { setLogSink } from '../../gateway/src/log.ts';
import { ReceiptBook } from '../../gateway/src/receipts.ts';
import { ShieldedService, ZDR_LIST } from '../../gateway/src/shielded.ts';
import { InviteBook } from '../../gateway/src/shieldedTickets.ts';
import { randomBytes, bytesToHex } from '../../attest/src/bytes.ts';
import { TICKET_ORIGIN, SHIELDED_CREDIT_ORIGIN, PROGRAM_TICKET_ORIGIN } from '../../attest/src/credits.ts';
import { inProcessFetch } from '../../gateway/test/helpers.ts';

vi.setConfig({ testTimeout: 30_000 });
const API = 'http://gw/api', HAIKU = 'shielded/anthropic/claude-haiku-5.5', LUNA = 'shielded/openai/gpt-6-luna';
const ep = (model_id: string, tag: string, o: Record<string, unknown> = {}) => ({ model_id, provider_name: 'P', tag, safety_retention: false, status: 0, context_length: 200_000, max_completion_tokens: 64_000, pricing: { prompt: '0.000001', completion: '0.000004' }, ...o });
const LIST = { data: [ep('anthropic/claude-haiku-5.5', 'vertex', { supported_parameters: ['tools'] }), ep('openai/gpt-6-luna', 'azure', { provider_name: 'Azure' })] };
const sse = (chunks: object[], fin = 'stop') => chunks.map((c) => `data: ${JSON.stringify({ choices: [{ delta: c }] })}\n\n`).join('') + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: fin }], usage: { cost: 0.0001 } })}\n\ndata: [DONE]\n\n`;

interface Env { f: typeof fetch; sent: any[]; invite: () => string; stop: string; reply: (b: any) => string; dir: string }
async function env(o: { logProgramKey?: boolean } = {}): Promise<Env> {
  setLogSink(() => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0sdk-sh-'));
  const e: Env = { f: undefined as any, sent: [], invite: () => '', stop: path.join(dir, 'off'), dir,
    // the simulated provider repeats the placeholders it got, so a test sees both sides of the swap
    reply: (b) => sse([{ content: 'Dear ' }, { content: (JSON.stringify(b.messages).match(/\[PERSON_\d+\]/) ?? ['you'])[0].slice(0, 5) }, { content: (JSON.stringify(b.messages).match(/\[PERSON_\d+\]/) ?? [''])[0].slice(5) + ', I saw ' + (JSON.stringify(b.messages).match(/\[EMAIL_\d+\]/) ?? ['no e-mail'])[0] + '.' }]) };
  const fake = (async (url: any, init?: any) => {
    if (String(url) === ZDR_LIST) return new Response(JSON.stringify(LIST));
    const b = JSON.parse(init.body); e.sent.push(b);
    return new Response(e.reply(b), { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  const book = new ReceiptBook(fs.mkdtempSync(path.join(os.tmpdir(), 'r0sh-book-')), ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32)));
  const issuer = await CreditIssuer.create(), gk = await loadOrCreateGatewayKey();
  const pIssuer = await CreditIssuer.create({ origin: PROGRAM_TICKET_ORIGIN });
  const invites = new InviteBook(path.join(dir, 'inv.json'));
  e.invite = () => invites.add();
  const svc = new ShieldedService({ key: () => 'k', creditUsd: 0.001, dataDir: dir, fetchImpl: fake, credits: await CreditIssuer.create({ origin: SHIELDED_CREDIT_ORIGIN }),
    tickets: { issuer: await CreditIssuer.create({ origin: TICKET_ORIGIN }), invites }, programs: { tickets: pIssuer, off: () => fs.existsSync(e.stop) } });
  await svc.refresh();
  const keylog = new KeyLog(path.join(dir, 'keylog.json'), { address: book.signer, sign: (m) => book.signText(m) });
  for (const k of gatewayKeys(gk)) keylog.add('ohttp-key', bytesToHex(k.config));
  keylog.add('credit-issuer-key', issuer.publicKeyB64); keylog.add('receipt-signer', book.signer); keylog.add('receipt-pq-key', book.pqKeyId);
  if (o.logProgramKey !== false) keylog.add('shielded-program-ticket-key', pIssuer.publicKeyB64);
  const app = createApp({ upstream: await MockUpstream.create(0), issuer, gatewayKey: gk, freeCreditsPerDay: 50, relayLimitPerMin: 10_000, maxBody: 1_500_000, shielded: svc,
    extraRoutes: { ...book.routes(), ...keylog.routes() }, publicConfig: () => ({ receiptSigner: book.signer, receiptPqKeyId: book.pqKeyId }) } as any);
  e.f = inProcessFetch(app.handle, 'agent-machine');
  return e;
}
const client = (e: Env, invite: string | null = e.invite()) => new R0({ free: true, api: API, fetchImpl: e.f, creditsFile: false, shieldedTicketsFile: false, ...(invite ? { shieldedInvite: invite } : {}) });
const TR = 'My name is Mehmet Yılmaz, my email is mehmet@example.com and my phone is 0532 000 00 00. Write a short message to my landlord Ayşe Demir about a broken heater.';

let e: Env;
beforeAll(async () => { e = await env(); });

describe('S1-dev: Shielded in the SDK', () => {
  it('only by name: the default model list has none; without an invite a Shielded model is refused with a plain reason and nothing is sent', async () => {
    const r0 = client(e, null);
    expect((await r0.models.list()).data.some((m) => m.id.startsWith('shielded/'))).toBe(false);
    const sh = await r0.models.list({ shielded: true });
    expect(sh.data.map((m) => m.id)).toEqual([HAIKU, LUNA]);
    expect(sh.data[0]).toMatchObject({ owned_by: 'shielded', r0: { shielded: true, note: SHIELDED_LABEL, tools: true } });
    const before = e.sent.length;
    await expect(r0.chat.completions.create({ model: HAIKU, messages: [{ role: 'user', content: 'x' }] })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/invite code/) });
    expect(e.sent.length).toBe(before);
    expect(() => new R0({ free: true, shieldedInvite: 'hello' })).toThrow(/invite code/);
  });

  it('swaps names, e-mail and phone (Turkish letters too) before sending and puts them back in the answer; labelled Shielded, never verified, no receipt', async () => {
    const r0 = client(e);
    const res = await r0.chat.completions.create({ model: HAIKU, messages: [{ role: 'user', content: TR }] });
    const up = JSON.stringify(e.sent[e.sent.length - 1].messages);
    for (const v of ['Mehmet', 'Yılmaz', 'mehmet@example.com', '0532', 'Ayşe', 'Demir']) expect(up).not.toContain(v);
    expect(up).toMatch(/\[PERSON_1\]/); expect(up).toMatch(/\[EMAIL_1\]/); expect(up).toMatch(/\[PHONE_1\]/);
    expect(res.choices[0].message.content).toBe('Dear Mehmet Yılmaz, I saw mehmet@example.com.');
    expect(res.r0.verification).toEqual({ state: 'shielded', provider: 'shielded' });
    expect(res.r0.shielded).toMatchObject({ note: SHIELDED_LABEL });
    expect((res.r0.shielded!.swapped as any).email).toBe(1);
    expect(res.r0.receipt).toBeUndefined();
    expect(JSON.stringify(res)).not.toMatch(/verified|end-to-end/i);
  });

  it('REVIEW-B: a name without a cue in mid-sentence is swapped too, as in the app', async () => {
    const r0 = client(e);
    await r0.chat.completions.create({ model: HAIKU, messages: [{ role: 'user', content: 'Sarah owes her supplier Tunde money for the cement. Draft a reminder.' }] });
    const up = JSON.stringify(e.sent[e.sent.length - 1].messages);
    expect(up).not.toMatch(/Tunde|Sarah/); expect(up).toMatch(/supplier \[PERSON_2\] money/);
  });

  it('streaming: the answer comes back with the values restored, also when a placeholder is split over two pieces', async () => {
    const r0 = client(e);
    let text = '', last: any;
    for await (const c of await r0.chat.completions.create({ model: HAIKU, messages: [{ role: 'user', content: 'Dear Maria Lopez, my email is maria@example.org' }], stream: true })) { text += c.choices[0]?.delta?.content ?? ''; if (c.r0) last = c.r0; }
    expect(text).toBe('Dear Maria Lopez, I saw maria@example.org.');
    expect(last.shielded.note).toBe(SHIELDED_LABEL);
  });

  it('refuses what cannot be swapped or is not offered, before sending: images, sampling settings, response formats, tools for a model without them', async () => {
    const r0 = client(e), before = e.sent.length;
    await expect(r0.chat.completions.create({ model: HAIKU, messages: [{ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }] })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/text only/) });
    await expect(r0.chat.completions.create({ model: HAIKU, messages: [{ role: 'user', content: 'a' }], temperature: 0.2 })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/temperature/) });
    await expect(r0.chat.completions.create({ model: HAIKU, messages: [{ role: 'user', content: 'a' }], response_format: { type: 'json_object' } })).rejects.toMatchObject({ status: 400 });
    await expect(r0.chat.completions.create({ model: LUNA, messages: [{ role: 'user', content: 'a' }], tools: [{ type: 'function', function: { name: 'f', parameters: { type: 'object' } } }] })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/tools/) });
    await expect(r0.chat.completions.create({ model: 'shielded/openai/gpt-6.1-sol', messages: [{ role: 'user', content: 'a' }] })).rejects.toMatchObject({ status: 404 });
    expect(e.sent.length).toBe(before);
  });

  it('tools: tool results and earlier calls are swapped too; the arguments of a new call come back with the real values', async () => {
    const r0 = client(e);
    e.reply = (b) => { const p = (JSON.stringify(b.messages).match(/\[EMAIL_\d+\]/) ?? ['?'])[0]; return sse([{ tool_calls: [{ index: 0, id: 'call_9', type: 'function', function: { name: 'send', arguments: `{"to":"${p.slice(0, 4)}` } }] }, { tool_calls: [{ index: 0, function: { arguments: `${p.slice(4)}"}` } }] }], 'tool_calls'); };
    const res = await r0.chat.completions.create({ model: HAIKU, tools: [{ type: 'function', function: { name: 'send', description: 'Send mail', parameters: { type: 'object', properties: { to: { type: 'string' } } } } }],
      messages: [{ role: 'user', content: 'Mail my friend' }, { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'lookup', arguments: '{"who":"friend"}' } }] }, { role: 'tool', tool_call_id: 'c1', content: 'friend: tom@example.net' }] as any });
    const up = JSON.stringify(e.sent[e.sent.length - 1]);
    expect(up).not.toContain('tom@example.net');
    expect(e.sent[e.sent.length - 1].tools[0].function.name).toBe('send');
    expect(res.choices[0]).toMatchObject({ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'call_9', type: 'function', function: { name: 'send', arguments: '{"to":"tom@example.net"}' } }] } });
    e.reply = (b) => sse([{ content: 'ok' }]);
  });

  it('the stop switch: a plain refusal, nothing sent', async () => {
    const e2 = await env();
    fs.writeFileSync(e2.stop, 'x');
    await expect(client(e2).chat.completions.create({ model: HAIKU, messages: [{ role: 'user', content: 'a' }] })).rejects.toMatchObject({ message: expect.stringMatching(/not open to programs/) });
    expect(e2.sent.length).toBe(0);
  });

  it('a program ticket key missing from the public key log: nothing is claimed or sent', async () => {
    const e3 = await env({ logProgramKey: false });
    await expect(client(e3).chat.completions.create({ model: HAIKU, messages: [{ role: 'user', content: 'a' }] })).rejects.toMatchObject({ message: expect.stringMatching(/public key log/) });
    expect(e3.sent.length).toBe(0);
  });

  it('shieldRequest: one placeholder per value across messages; code identifiers stay as they are', () => {
    const r = shieldRequest([{ role: 'user', content: 'My email is a@b.co' }, { role: 'assistant', content: 'Noted a@b.co' }, { role: 'user', content: 'function sendMail(to) { return fetchUser(userId); }' }]);
    expect(r.messages[0].content).toBe('My email is [EMAIL_1]');
    expect(r.messages[1].content).toBe('Noted [EMAIL_1]');
    expect(r.messages[2].content).toBe('function sendMail(to) { return fetchUser(userId); }');
  });

  it('code survives the swap: typical source keeps its syntax and identifiers, and every swapped value comes back exactly', async () => {
    const { unshield } = await import('../../app/src/lib/shield.ts');
    const code = [
      "import { Component } from '@angular/core';\n@Component({ selector: 'app-root' })\nexport class AppComponent { title = 'Dear reader'; }",
      '/**\n * @param {string} user\n * @returns {Promise<void>}\n */\nfunction f(user) { return user?.email ?? null; }',
      '"dependencies": { "@types/node": "^22.0.0", "react": "19.1.0" }, "version": "2025.12.31"',
      'fn main() { let v = vec![1, 2, 3]; println!("{:?}", v); }',
      'for (let i = 0; i < 1000000; i++) total += prices[i] * 1.2;',
    ];
    for (const c of code) expect(shieldRequest([{ role: 'user', content: c }]).messages[0].content).toBe(c); // nothing personal: unchanged
    const withData = "const ADMIN = { name: 'My name is Bob', email: 'ops@acme.io', phone: '+1 415 555 0100' };\ngit clone git@github.com:acme/app.git";
    const r = shieldRequest([{ role: 'user', content: withData }]);
    expect(r.messages[0].content).toBe("const ADMIN = { name: 'My name is [PERSON_1]', email: '[EMAIL_1]', phone: '[PHONE_1]' };\ngit clone [EMAIL_2]:acme/app.git");
    expect(unshield(r.messages[0].content as string, r.map)).toBe(withData);
  });
});
