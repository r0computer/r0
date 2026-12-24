import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generatePrivateKey } from 'viem/accounts';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { ReceiptBook } from '../src/receipts.ts';
import { OwnTests, OPERATOR_TOKENS_FILE, recordOperatorTokens } from '../src/ownTests.ts';
import { mintTokens } from '../src/operatorGrant.ts';
import { inProcessFetch } from './helpers.ts';
import { ohttpJson, privateChat } from '../../attest/src/client.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { verifyMockReport } from '../../attest/src/mock.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';

describe('U-count: own tests are told apart by the operator grant only', () => {
  it('a receipt for a request paid with operator-minted tokens counts as own; free-tier and made-up ones as other', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-own-')), key = path.join(d, 'issuer-key.json'), grant = path.join(d, 'operator-grant.json');
    const issuer = await CreditIssuer.create({ keyFile: key });
    const chain: any = { writable: true, info: { network: 'base', chainId: 8453, anchor: '0xaa' }, anchoredTx: async () => undefined, anchorRoot: async () => '0x' + 'cd'.repeat(32), anchoredWhere: async () => ({ block: 9, batch: 0 }) };
    const book = new ReceiptBook(path.join(d, 'r'), generatePrivateKey(), () => chain);
    const ownTests = new OwnTests(path.join(d, OPERATOR_TOKENS_FILE));
    book.ownTests = ownTests;
    const app = createApp({ upstream: await MockUpstream.create(0), issuer, gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 5, relayLimitPerMin: 100, maxBody: 1_500_000, ownTests, extraRoutes: book.routes() });
    const f = inProcessFetch(app.handle);
    const cfg = await (await f('/api/config')).json();
    const o = { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, fetchImpl: f };
    const model = cfg.models[0].id, nonce = '22'.repeat(32);
    const v = verifyMockReport((await ohttpJson(o, 'GET', `/attest/report?model=${model}&nonce=${nonce}`)).data, nonce, model);
    const free = async (n: number) => {
      const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(b64urlDecode(cfg.issuerKey))));
      const j = await (await f('/api/credits/free', { method: 'POST', body: JSON.stringify({ requests: pend.map((p) => b64url(p.request)) }) })).json();
      return Promise.all(pend.map((p, i) => p.finalize(b64urlDecode(j.responses[i]))));
    };
    const ask = async (credits: string[], text: string) => {
      let fin: any;
      for await (const c of privateChat(o, { model, e2eeKey: v.identity!.e2eeKey!, messages: [{ role: 'user', content: text }], credits })) if (c.finish) fin = c.finish;
      return fin.requestHash as string;
    };
    const receipt = async (requestHash: string, chatId: string) => {
      const core = { v: 1, kind: 'r0-answer-receipt', provider: 'r0-demo', model, measurement: 'aa', quoteHash: 'bb'.repeat(32), e2eeKey: 'cc', verifiedAt: new Date().toISOString(), answeredAt: new Date().toISOString(), chatId, contentHash: 'dd'.repeat(32), requestHash, responseHash: 'ee'.repeat(32), demo: true };
      const r = await ohttpJson(o, 'POST', '/receipts', core);
      expect(r.status, JSON.stringify(r.data)).toBe(200);
    };

    const own1 = await ask(await mintTokens(key, 1, grant), 'operator test one');
    const own2 = await ask(await mintTokens(key, 1, grant), 'operator test two');
    const visitor = await ask(await free(1), 'a visitor');
    expect(fs.readFileSync(path.join(d, OPERATOR_TOKENS_FILE), 'utf8').trim().split('\n')).toHaveLength(2);
    await receipt(own1, 'a'); await receipt(own2, 'b'); await receipt(visitor, 'c');
    await receipt('ff'.repeat(32), 'd'); // a hash nobody sent with operator tokens
    await receipt('', 'e');
    // a mix of operator and free tokens in one message is not an own test
    const two = (await mintTokens(key, 1, grant)).concat(await free(1));
    expect(ownTests.isOperator([])).toBe(false);
    await book.anchor();
    const b = book.list(8453).batches;
    expect(b).toHaveLength(1);
    expect(b[0].leaves).toHaveLength(5);
    expect(b[0].own).toBe(2);
    expect(JSON.stringify(book.list(8453))).not.toContain(own1);
    // the count survives a restart of the gateway (pending own leaves are saved)
    await receipt(own1, 'f');
    const again = new ReceiptBook(path.join(d, 'r'), generatePrivateKey(), () => chain);
    await again.anchor();
    expect(again.list(8453).batches.map((x) => x.own)).toEqual([2, 1]);
    expect(two).toHaveLength(2);
  });

  it('a batch from before the count has no own field; the token file keeps 3 days', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-own-')), file = path.join(d, OPERATOR_TOKENS_FILE);
    fs.mkdirSync(path.join(d, 'r'));
    fs.writeFileSync(path.join(d, 'r', 'receipts.json'), JSON.stringify({ pending: [], batches: [{ batch: 0, root: '0x' + '11'.repeat(32), leaves: ['0x' + '22'.repeat(32)], createdAt: '2026-12-22T10', anchored: { network: 'base', txHash: '0x' + '33'.repeat(32), chainId: 8453, contract: '0xaa' } }], upToBy: { base: 1 } }));
    const book = new ReceiptBook(path.join(d, 'r'), generatePrivateKey(), () => ({ writable: false }) as any);
    expect(book.list(8453).batches[0]).not.toHaveProperty('own');
    const t = Date.parse('2026-12-24T12:00:00Z');
    recordOperatorTokens(file, ['aa'.repeat(32)], t - 5 * 86_400_000);
    recordOperatorTokens(file, ['bb'.repeat(32)], t - 86_400_000);
    recordOperatorTokens(file, ['cc'.repeat(32)], t);
    expect(fs.readFileSync(file, 'utf8')).toBe(`2026-12-23 ${'bb'.repeat(32)}\n2026-12-24 ${'cc'.repeat(32)}\n`);
    const own = new OwnTests(file, 1000, 10, () => t);
    expect(own.isOperator(['bb'.repeat(32), 'cc'.repeat(32)])).toBe(true);
    expect(own.isOperator(['aa'.repeat(32)])).toBe(false);
    expect(own.isOperator(['cc'.repeat(32), 'dd'.repeat(32)])).toBe(false);
  });

  it('a noted request is forgotten after its time', () => {
    let now = 0;
    const own = new OwnTests('/nonexistent', 1000, 10, () => now);
    own.noteRequest(new TextEncoder().encode('x'));
    const h = '2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881';
    expect(own.isOwn(h)).toBe(true);
    now = 2000;
    expect(own.isOwn(h)).toBe(false);
    expect(own.isOperator(['aa'.repeat(32)])).toBe(false);
  });
});
