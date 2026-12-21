// U-websearch: paid by the device, seen by r0 only as "with search", released when the model did not search.
import { describe, it, expect, beforeAll } from 'vitest';
import { createApp } from '../src/app.ts';
import { MockEhbpUpstream, MOCK_B_MODELS } from '../src/upstream/mockEhbp.ts';
import { TinfoilUpstream, SEARCH_CREDITS } from '../src/upstream/tinfoil.ts';
import { SEARCHES_PER_DAY } from '../src/upstream/trailerPost.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { inProcessFetch } from './helpers.ts';
import { ohttpJson } from '../../attest/src/client.ts';
import { sealedChat } from '../../attest/src/sealedChat.ts';
import { askSpent } from '../../attest/src/creditSettle.ts';
import { openRequest } from '../../attest/src/ehbp.ts';
import { KEM_XWING, xwing } from '../../attest/src/hpke.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { verifyMockEhbpReport } from '../../attest/src/mock.ts';
import { newNonce } from '../../attest/src/near.ts';
import { b64url, b64urlDecode, dec, hexToBytes, randomBytes } from '../../attest/src/bytes.ts';

const logs: string[] = [], model = MOCK_B_MODELS[0].id;
let o: any, mint: (n: number) => Promise<string[]>, id: any;
beforeAll(async () => {
  setLogSink((l) => logs.push(l));
  const issuer = await CreditIssuer.create();
  const app = createApp({ upstream: new MockEhbpUpstream(0), issuer, gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 100, relayLimitPerMin: 1000, maxBody: 1_500_000 });
  const f = inProcessFetch(app.handle), cfg = await (await f('/api/config')).json();
  o = { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f };
  mint = async (n) => {
    const p = await Promise.all(Array.from({ length: n }, () => prepareToken(b64urlDecode(cfg.issuerKey))));
    const j = await (await f('/api/credits/free', { method: 'POST', body: JSON.stringify({ requests: p.map((x) => b64url(x.request)) }) })).json();
    return Promise.all(p.map((x, i) => x.finalize(b64urlDecode(j.responses[i]))));
  };
  const nonce = newNonce();
  id = verifyMockEhbpReport((await ohttpJson(o, 'GET', `/attest/report?model=${encodeURIComponent(model)}&nonce=${nonce}`)).data, nonce, model).identity;
});
async function ask(q: string, tokens: string[], search: boolean) {
  let text = '', use: any;
  for await (const ev of sealedChat(o, { model, providerModel: 'llama-sim', e2eeKey: id.e2eeKey, kem: 'xwing', host: id.host, messages: [{ role: 'user', content: q }], credits: tokens, search })) { text += ev.delta ?? ''; if (ev.search) use = ev.search; }
  return { text, use };
}

describe('U-websearch', () => {
  it('a paid search: markers are out of the answer, the words that left are recorded, all credits are spent', async () => {
    const t = await mint(4);
    const r = await ask('SECRETWORD news', t, true);
    expect(r.text).not.toContain('tinfoil-event');
    expect(r.text).toMatch(/simulated provider B/);
    expect(r.use.queries).toEqual([{ asked: 'SECRETWORD news jane@example.org', sent: 'SECRETWORD news', ok: true }]);
    expect(r.use.sources).toHaveLength(2);
    expect(await askSpent(o, t[0])).toBe(true); expect(await askSpent(o, t[3])).toBe(true);
    expect(logs.join('\n')).not.toMatch(/SECRETWORD|jane|news\.example/);
  });
  it('U-effort: the thinking level reaches the model inside the sealed body, and no header or log names it', async () => {
    const sent: string[] = [], real = o.fetchImpl;
    for (const [effort, says] of [['low', 'thinking: low'], [undefined, 'simulated provider B)']] as const) {
      let text = '';
      for await (const ev of sealedChat({ ...o, fetchImpl: (u: any, i: any) => { sent.push(JSON.stringify(i?.headers ?? {})); return real(u, i); } }, { model, providerModel: 'llama-sim', e2eeKey: id.e2eeKey, kem: 'xwing', host: id.host, messages: [{ role: 'user', content: 'hi' }], credits: await mint(1), effort })) text += ev.delta ?? '';
      expect(text).toContain(says);
    }
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.join() + logs.join()).not.toMatch(/effort|thinking/);
  });
  it('no search happened: only the message is charged', async () => {
    const t = await mint(4);
    expect((await ask('#nosearch hello', t, true)).use.queries).toEqual([]);
    expect(await askSpent(o, t[0])).toBe(true);
    for (const x of t.slice(1)) expect(await askSpent(o, x)).toBe(false);
  });
  it('without paying for it, a declared search is refused and nothing is spent; without the switch nothing changes', async () => {
    const t = await mint(1);
    await expect(ask('hello', t, true)).rejects.toThrow(/needs 4 credit/);
    expect(await askSpent(o, t[0])).toBe(false);
    const r = await ask('hello', t, false);
    expect(r.use).toBeUndefined(); expect(r.text).not.toContain('tinfoil-event');
  });
  it('the sealed body asks for the filters by name and forbids opening pages', async () => {
    const k = xwing.keypair(randomBytes(32)); let body: any, head: any;
    const bytesToHex = (b: Uint8Array) => Buffer.from(b).toString('hex');
    const seal = await import('../../attest/src/ehbp.ts');
    const { SEARCH_FIELDS } = await import('../../attest/src/searchEvents.ts');
    const s = seal.sealRequest(KEM_XWING, hexToBytes(bytesToHex(k.pk)), new TextEncoder().encode(JSON.stringify({ ...SEARCH_FIELDS })));
    body = JSON.parse(dec.decode(openRequest(KEM_XWING, k.sk, s.encHex, s.body).plaintext)); head = s.encHex;
    expect(head).toMatch(/^[0-9a-f]+$/);
    expect(body).toEqual({ web_search_options: { search_context_size: 'medium', external_web_access: false }, pii_check_options: { enabled: true }, prompt_injection_check_options: { enabled: true } });
  });
  it('Tinfoil: sold only when switched on, up to the daily limit; a paid search is not counted as unpaid', async () => {
    const seen: any[] = [];
    const t = new TinfoilUpstream('KEY', (async () => { throw new Error('no network'); }) as any, undefined, undefined, undefined, async (_u, h) => { seen.push(h); return { status: 200, headers: {}, body: (async function* () { yield new Uint8Array(1); })(), trailers: () => ({ 'x-tinfoil-usage-metrics': 'model=gpt-oss-120b,web_search_calls=1' }) }; });
    (t as any).available = [{ id: 'tinfoil/gpt-oss-120b' }];
    expect(t.models()[0].webSearch).toBeUndefined();
    t.webSearch = true;
    expect(t.models()[0].webSearch).toBe(SEARCH_CREDITS);
    const h = { 'x-r0-enclave-host': 'router-0.tinfoil.sh', 'ehbp-encapsulated-key': 'ab' };
    for (let i = 0; i < SEARCHES_PER_DAY; i++) { const r = await t.chat('tinfoil/gpt-oss-120b', { ...h, 'x-r0-search': '1' }, new Uint8Array(1)); for await (const _ of r.stream) { /* read */ } expect(r.searches?.()).toBe(1); }
    expect(seen[0]['x-tinfoil-events']).toBe('web_search');
    expect(t.models()[0].webSearch).toBeUndefined(); // the day's searches are used up; the model stays
    await t.chat('tinfoil/gpt-oss-120b', h, new Uint8Array(1));
    expect(seen.at(-1)['x-tinfoil-events']).toBeUndefined();
    expect(logs.join('\n')).not.toContain('search_unpaid');
  });
  it('Tinfoil: requests that fail or do not search leave the day\'s searches alone; many at once cannot pass the limit', async () => {
    let mode: 'throw' | 'refuse' | 'none' | 'search' = 'throw', ran = 0;
    const t = new TinfoilUpstream('KEY', (async () => { throw new Error('no network'); }) as any, undefined, undefined, undefined, async () => {
      await new Promise((r) => setTimeout(r, 1));
      if (mode === 'throw') throw new Error('unreachable');
      if (mode === 'search') ran++;
      return { status: mode === 'refuse' ? 400 : 200, headers: {}, body: (async function* () { yield new Uint8Array(1); })(), trailers: () => ({ 'x-tinfoil-usage-metrics': `web_search_calls=${mode === 'search' ? 1 : 0}` }) };
    });
    (t as any).available = [{ id: 'tinfoil/gpt-oss-120b' }]; t.webSearch = true;
    const go = async () => { const r = await t.chat('tinfoil/gpt-oss-120b', { 'x-r0-enclave-host': 'router-0.tinfoil.sh', 'ehbp-encapsulated-key': 'ab', 'x-r0-search': '1' }, new Uint8Array(1)); for await (const _ of r.stream) { /* read */ } return r.status; };
    for (const m of ['throw', 'refuse', 'none'] as const) { mode = m; for (let i = 0; i < SEARCHES_PER_DAY + 5; i++) await go().catch(() => {}); expect(t.models()[0].webSearch, m).toBe(SEARCH_CREDITS); }
    mode = 'search';
    const st = await Promise.all(Array.from({ length: SEARCHES_PER_DAY + 20 }, go));
    expect(ran).toBe(SEARCHES_PER_DAY); expect(st.filter((x) => x === 503)).toHaveLength(20);
    expect(t.models()[0].webSearch).toBeUndefined();
  });
});
