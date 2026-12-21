// U-searchrefund: the message and its web search are settled apart, with the app's own send code against the gateway.
import { it, expect, vi, beforeAll, describe } from 'vitest';
import { inProcessFetch } from '../../gateway/test/helpers.ts';
import { createApp } from '../../gateway/src/app.ts';
import { MockEhbpUpstream, MOCK_B_MODELS } from '../../gateway/src/upstream/mockEhbp.ts';
import { CreditIssuer } from '../../gateway/src/credits.ts';
import { loadOrCreateGatewayKey } from '../../gateway/src/ohttpLayer.ts';
import { setLogSink } from '../../gateway/src/log.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { verifyMockEhbpReport } from '../../attest/src/mock.ts';
import { newNonce } from '../../attest/src/near.ts';
import { ohttpJson } from '../../attest/src/client.ts';
import { openRequest, responseSealer } from '../../attest/src/ehbp.ts';
import { KEM_XWING } from '../../attest/src/hpke.ts';

const store = new Map<string, string>(); let ident: any;
vi.mock('../src/lib/vault.ts', () => ({ get: async (k: string) => (store.has(k) ? JSON.parse(store.get(k)!) : undefined), put: async (k: string, v: unknown) => { store.set(k, JSON.stringify(v)); }, del: async (k: string) => { store.delete(k); }, isUnlocked: () => true }));
vi.mock('../src/lib/verify.ts', () => ({ verifyModel: async () => ({ state: 'demo', summary: '', checks: [], identity: ident, provider: 'x', verifiedAt: '', nonce: 'n' }) }));

const model = MOCK_B_MODELS[0].id, enc = new TextEncoder();
let cfg: any, issuer: CreditIssuer, pieces: string[] = [], pause = 0, searches = 0, refuse = 0, credits: any, runTurn: any;
class Up extends MockEhbpUpstream {
  async chat(_m: string, h: Record<string, string>, body: Uint8Array): Promise<any> {
    if (refuse) return { status: refuse, contentType: 'application/json', stream: (async function* () { yield enc.encode('{"error":"busy"}'); })() };
    const s = responseSealer(openRequest(KEM_XWING, (this as any).key.sk, h['ehbp-encapsulated-key'], body)), p = pieces, ms = pause, n = searches;
    const ev = (o: object) => s.seal(enc.encode(`data: ${JSON.stringify(o)}\n\n`));
    return { status: 200, contentType: 'text/event-stream', searches: () => n, headers: { 'ehbp-response-nonce': s.nonceHex }, stream: (async function* () { for (const x of p) { yield ev({ choices: [{ delta: { content: x } }] }); if (ms) await new Promise((r) => setTimeout(r, ms)); } yield ev({ choices: [{ delta: {}, finish_reason: 'stop' }] }); })() };
  }
}
const mark = (status: string) => `\n<tinfoil-event>${JSON.stringify({ type: 'tinfoil.web_search_call', item_id: 'w', status, action: { type: 'search', query: 'q' } })}</tinfoil-event>\n`;
beforeAll(async () => {
  setLogSink(() => {}); issuer = await CreditIssuer.create();
  const f = inProcessFetch(createApp({ upstream: new Up(0), issuer, gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 10_000, maxBody: 1_500_000 } as any).handle);
  // Stop: the app's side of the connection ends, the gateway reads on.
  vi.stubGlobal('fetch', async (u: any, i: any) => {
    const sig: AbortSignal | undefined = i?.signal, gone = sig && new Promise<never>((_, no) => sig.addEventListener('abort', () => no(sig.reason)));
    gone?.catch(() => {});
    const r: Response = await (gone ? Promise.race([f(u, i), gone]) : f(u, i)); if (!sig || !r.body) return r;
    const rd = r.body.getReader();
    return new Response(new ReadableStream({ start(c) { sig.addEventListener('abort', () => { try { c.error(sig.reason); } catch { /* ended */ } }); void (async () => { for (;;) { const x = await rd.read(); try { if (x.done) { c.close(); return; } c.enqueue(x.value); } catch { if (x.done) return; } } })(); } }), { status: r.status, headers: r.headers });
  });
  cfg = await (await f('/api/config')).json(); const n = newNonce();
  ident = verifyMockEhbpReport((await ohttpJson({ relayUrl: '/api/relay', ...cfg }, 'GET', `/attest/report?model=${encodeURIComponent(model)}&nonce=${n}`)).data, n, model).identity;
  credits = await import('../src/lib/credits.ts'); ({ runTurn } = await import('../src/lib/send.ts'));
});
async function send(o: { stopOnText?: boolean; stopAfter?: number } = {}) {
  store.clear();
  const p = await Promise.all(Array.from({ length: 4 }, () => prepareToken(issuer.publicKeyBytes))), s = await issuer.issue(p.map((x) => x.request));
  await credits.importTokens(cfg, await Promise.all(p.map((x, i) => x.finalize(s[i]))));
  const ac = new AbortController(); if (o.stopAfter) setTimeout(() => ac.abort(), o.stopAfter);
  return runTurn(cfg, { id: 'c', model, messages: [{ role: 'user', content: 'hi', at: '' }] } as any, { onVerified() {}, onDelta() { if (o.stopOnText) ac.abort(); } }, ac.signal, true);
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const wallet = async () => { await credits.checkDoubt(cfg, 0); return credits.balance(cfg); };

describe('U-searchrefund (1 credit for the message, 3 for the search)', () => {
  it('answered without a search, or with one that failed: the search part comes back', async () => {
    pieces = ['hello']; searches = 0; await send(); await wait(50); expect(await wallet()).toBe(3);
    pieces = [mark('failed'), 'sorry']; const m = await send(); expect(m.search.queries).toEqual([{ asked: 'q', ok: false }]); await wait(50); expect(await wallet()).toBe(3);
  });
  it('a search that ran stays paid, and is not asked about', async () => {
    pieces = [mark('completed'), 'answer']; searches = 1; await send(); await wait(50); expect(await wallet()).toBe(0); expect(JSON.parse(store.get('credits-doubt') ?? '[]')).toEqual([]);
    pieces = [mark('failed'), 'answer']; await send(); await wait(50); expect(await wallet()).toBe(0); // the provider counted it after all
  });
  it('Stop: "spent" while the gateway still reads is not the last word', async () => {
    pieces = ['a ', 'b ', 'c ', 'd ']; pause = 120; searches = 0;
    const m = await send({ stopOnText: true }); expect(m.stopped).toBe(true);
    expect(await wallet()).toBe(0); expect(JSON.parse(store.get('credits-doubt')!)).toHaveLength(1);
    await wait(700); expect(await wallet()).toBe(3); expect(JSON.parse(store.get('credits-doubt')!)).toEqual([]);
    pause = 0;
  });
  it('refused by the provider: everything is back at once', async () => {
    refuse = 503; await send(); refuse = 0; expect(await credits.balance(cfg)).toBe(4);
  });
});
