// U-failprice: an automatic switch to the same model at another provider never costs more than the model picked,
// checked with the app's own send code against the gateway.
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

const store = new Map<string, string>(); let ident: any;
const PICKED = 'other/picked-model';
vi.mock('../src/lib/vault.ts', () => ({ get: async (k: string) => (store.has(k) ? JSON.parse(store.get(k)!) : undefined), put: async (k: string, v: unknown) => { store.set(k, JSON.stringify(v)); }, del: async (k: string) => { store.delete(k); }, isUnlocked: () => true }));
// The picked model's enclave does not verify; the stand-in's does.
vi.mock('../src/lib/verify.ts', () => ({
  verifyModel: async (_c: unknown, id: string) => id === PICKED
    ? { state: 'failed', summary: '', checks: [{ id: 'quote', status: 'fail', label: 'quote' }], provider: 'a', verifiedAt: '', nonce: 'n' }
    : { state: 'demo', summary: '', checks: [], identity: ident, provider: 'b', verifiedAt: '', nonce: 'n' },
  notCheckedWhy: () => undefined,
}));

const alt = MOCK_B_MODELS[0];
let cfg: any, issuer: CreditIssuer, credits: any, runTurn: any;
beforeAll(async () => {
  setLogSink(() => {}); issuer = await CreditIssuer.create();
  const f = inProcessFetch(createApp({ upstream: new MockEhbpUpstream(0), issuer, gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 10_000 } as any).handle);
  vi.stubGlobal('fetch', (u: any, i: any) => f(u, i));
  cfg = await (await f('/api/config')).json(); const n = newNonce();
  ident = verifyMockEhbpReport((await ohttpJson({ relayUrl: '/api/relay', ...cfg }, 'GET', `/attest/report?model=${encodeURIComponent(alt.id)}&nonce=${n}`)).data, n, alt.id).identity;
  credits = await import('../src/lib/credits.ts'); ({ runTurn } = await import('../src/lib/send.ts'));
});
async function send(pickedCredits: number) {
  store.clear();
  const p = await Promise.all(Array.from({ length: 4 }, () => prepareToken(issuer.publicKeyBytes))), s = await issuer.issue(p.map((x) => x.request));
  await credits.importTokens(cfg, await Promise.all(p.map((x, i) => x.finalize(s[i]))));
  const real = cfg.models.find((m: any) => m.id === alt.id);
  const picked = { ...real, id: PICKED, provider: 'other', credits: pickedCredits, creditsPer64k: real.creditsPer64k };
  const c = { ...cfg, models: [picked, real] };
  return { real, msg: await runTurn(c, { id: 'c', model: PICKED, messages: [{ role: 'user', content: 'hi', at: '' }] } as any, { onVerified() {}, onDelta() {} }) };
}

describe('U-failprice', () => {
  it('a stand-in that costs more is not used: nothing sent, no credit spent, both prices named', async () => {
    const { real } = await send(0);
    const { msg } = await send(real.credits - 1);
    expect(msg.content).toBe('');
    expect(msg.error).toBe(`The same model at the other provider costs ${real.credits} credit${real.credits === 1 ? '' : 's'} for this message instead of ${real.credits - 1}, so r0 did not switch to it on its own and nothing was sent. Pick that model yourself if you accept the price.`);
    expect(msg.failover?.from).toBe(PICKED);
    expect(await credits.balance(cfg)).toBe(4);
  });
  it('a stand-in at the same price answers, as before', async () => {
    const { real, msg } = await send(MOCK_B_MODELS[0].credits);
    expect(msg.error).toBeUndefined();
    expect(msg.content.length).toBeGreaterThan(0);
    expect(msg.model).toBe(real.id);
    expect(await credits.balance(cfg)).toBe(4 - real.credits);
  });
});
