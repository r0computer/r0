// U-tokenworker: tokens made and finished through tokenWork.ts are real credits, the same with the worker, without one
// (fallback on the main thread) and when the worker dies; a refusal from the token code is passed on, not retried.
import { describe, it, expect, afterEach } from 'vitest';
const { CreditIssuer } = await import('../../gateway/src/credits.ts');
const work = await import('../src/lib/tokenWork.ts');
const { TICKET_ORIGIN: APP_TICKET } = await import('../src/lib/shieldTickets.ts');
const { TICKET_ORIGIN } = await import('../../attest/src/credits.ts');

// a Worker stand-in that runs tokenWorker.ts in this process (messages are passed as they are, not cloned)
let started = 0, loads = 0; // loads never resets: each fake worker loads its own copy of the module
class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null; onerror: ((e: any) => void) | null = null;
  scope: any;
  constructor() {
    started++;
    const me = this;
    this.scope = { onmessage: null, postMessage: (d: unknown) => queueMicrotask(() => me.onmessage?.({ data: d })) };
    (globalThis as any).self = this.scope;
    import(`../src/lib/tokenWorker.ts?fresh=${++loads}`).catch((e) => me.onerror?.(e));
  }
  postMessage(m: unknown) { queueMicrotask(() => this.scope.onmessage?.({ data: m })); }
  terminate() {}
}
class DeadWorker { onmessage: any = null; onerror: any = null; constructor() { started++; setTimeout(() => this.onerror?.({ preventDefault() {} }), 5); } postMessage() {} terminate() {} }

async function roundTrip(n = 3) {
  const issuer = await CreditIssuer.create();
  const pend = await work.prepareTokens(issuer.publicKeyBytes, undefined, n);
  const responses = await issuer.issue(pend.map((p) => p.request));
  const tokens = await work.finalizeTokens(issuer.publicKeyBytes, pend.map((p) => p.save()), responses);
  return { issuer, tokens, saved: pend.map((p) => p.save()), responses };
}

afterEach(() => { work.resetTokenWorker(); delete (globalThis as any).Worker; delete (globalThis as any).self; started = 0; });

describe('U-tokenworker', { timeout: 30_000 }, () => {
  it('without a Worker the main thread makes the same valid credits', async () => {
    const { issuer, tokens } = await roundTrip();
    expect(tokens).toHaveLength(3);
    expect((await issuer.redeem(tokens)).ok).toBe(true);
  });
  it('with a worker, tokens come from it and are valid credits', async () => {
    (globalThis as any).Worker = FakeWorker;
    const { issuer, tokens } = await roundTrip(12);
    expect(started).toBe(1);
    expect((await issuer.redeem(tokens)).ok).toBe(true);
  });
  it('progress is reported from the worker', async () => {
    (globalThis as any).Worker = FakeWorker;
    const seen: number[] = [];
    const issuer = await CreditIssuer.create();
    await work.prepareTokens(issuer.publicKeyBytes, undefined, 21, (i) => seen.push(i));
    expect(seen).toEqual([0, 10, 20]);
  });
  it('a worker that dies falls back to the main thread', async () => {
    (globalThis as any).Worker = DeadWorker;
    const { issuer, tokens } = await roundTrip();
    expect(started).toBe(1);
    expect((await issuer.redeem(tokens)).ok).toBe(true);
    await roundTrip(1); // no second try in the same page
    expect(started).toBe(1);
  });
  it('a refusal from the token code is passed on, not retried on the main thread', async () => {
    (globalThis as any).Worker = FakeWorker;
    const { saved, responses, issuer } = await roundTrip(2);
    await expect(work.finalizeTokens(issuer.publicKeyBytes, saved, responses.slice(1))).rejects.toThrow(/wrong number of credits/);
    const other = await CreditIssuer.create(); // a signature from another key does not finish
    await expect(work.finalizeTokens(other.publicKeyBytes, saved, responses)).rejects.toThrow();
  });
  it('the ticket origin kept in the app matches the token code', () => { expect(APP_TICKET).toEqual(TICKET_ORIGIN); });
});
