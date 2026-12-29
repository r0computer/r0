// NIGHT-51b: on a phone the wallet is another app, so r0's page is hidden (and may be frozen) while the user answers.
// Waits must count only the time r0 was on screen.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { shownTimer, shownDeadline, RETURN_GRACE_MS } from '../src/lib/shownTime.ts';
import { watchTx, watchCalls, type TxRead } from '../src/lib/txWatch.ts';
import { ensureChain, walletAccount } from '../src/lib/walletAsk.ts';

/** A page whose visibility the test switches. */
function page() {
  const fs = new Set<() => void>();
  const doc = {
    visibilityState: 'visible',
    addEventListener: (_: string, f: () => void) => { fs.add(f); },
    removeEventListener: (_: string, f: () => void) => { fs.delete(f); },
  };
  const set = (v: 'visible' | 'hidden') => { doc.visibilityState = v; for (const f of [...fs]) f(); };
  return { doc, hide: () => set('hidden'), show: () => set('visible'), listeners: () => fs.size };
}

afterEach(() => { vi.useRealTimers(); delete (globalThis as any).document; });

describe('shownTimer', () => {
  it('fires after the visible time only, with a grace after the page comes back', () => {
    vi.useFakeTimers();
    const p = page(), fire = vi.fn();
    shownTimer(60_000, fire, p.doc);
    vi.advanceTimersByTime(20_000);
    p.hide();
    vi.advanceTimersByTime(10 * 60_000); // in the wallet app for ten minutes
    expect(fire).not.toHaveBeenCalled();
    p.show();
    vi.advanceTimersByTime(RETURN_GRACE_MS - 1);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(40_000 - RETURN_GRACE_MS);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledTimes(1);
    expect(p.listeners()).toBe(0);
  });
  it('a page frozen while hidden wakes with its timer late: the hidden time still does not count', () => {
    vi.useFakeTimers();
    const p = page(), fire = vi.fn();
    shownTimer(60_000, fire, p.doc);
    vi.advanceTimersByTime(55_000);
    p.hide();
    vi.setSystemTime(Date.now() + 30 * 60_000); // frozen: the clock jumps, no timer ran
    p.show();
    vi.advanceTimersByTime(RETURN_GRACE_MS - 1);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledTimes(1);
  });
  it('cancel stops it and lets go of the page', () => {
    vi.useFakeTimers();
    const p = page(), fire = vi.fn();
    const stop = shownTimer(1000, fire, p.doc);
    stop();
    vi.advanceTimersByTime(5000);
    expect(fire).not.toHaveBeenCalled();
    expect(p.listeners()).toBe(0);
  });
  it('without a document it is a plain timer', () => {
    vi.useFakeTimers();
    const fire = vi.fn();
    shownTimer(1000, fire, undefined);
    vi.advanceTimersByTime(1000);
    expect(fire).toHaveBeenCalledTimes(1);
  });
  it('a deadline does not pass while hidden', () => {
    vi.useFakeTimers();
    const p = page();
    const d = shownDeadline(1000, p.doc);
    p.hide();
    vi.advanceTimersByTime(5000);
    expect(d.passed()).toBe(false);
    p.show();
    vi.advanceTimersByTime(RETURN_GRACE_MS);
    expect(d.passed()).toBe(true);
    d.stop();
    expect(p.listeners()).toBe(0);
  });
});

const ME = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8', H = '0x' + '12'.repeat(32);

describe('watchTx after a frozen page', () => {
  it('a failed read right after waking does not end the watch: the receipt is still found', async () => {
    const p = page(); (globalThis as any).document = p.doc;
    let n = 0;
    const read: TxRead = async (calls) => {
      n++;
      if (n === 1) return calls.map(() => ({ result: null })); // pending
      if (n === 2) { // the phone froze the page for 20 minutes and cut its connection
        p.hide(); (globalThis as any).__shift = 20 * 60_000; p.show();
        throw new TypeError('Load failed');
      }
      return calls.map((c) => c.method === 'eth_getTransactionReceipt' ? { result: { status: '0x1' } } : { result: null });
    };
    const now = Date.now;
    vi.spyOn(Date, 'now').mockImplementation(() => now() + ((globalThis as any).__shift ?? 0));
    try {
      const w = await watchTx(read, H, ME, { pollMs: 1, waitMs: 15 * 60_000 });
      expect(w).toEqual({ state: 'done', hash: H });
    } finally { vi.restoreAllMocks(); delete (globalThis as any).__shift; }
    expect(p.listeners()).toBe(0);
  });
  it('watchCalls likewise', async () => {
    const p = page(); (globalThis as any).document = p.doc;
    let n = 0;
    const request = async () => {
      n++;
      if (n === 1) return { status: 100 };
      if (n === 2) { p.hide(); (globalThis as any).__shift = 20 * 60_000; p.show(); throw new Error('gone'); }
      return { status: 200, receipts: [{ status: '0x1', transactionHash: H }] };
    };
    const now = Date.now;
    vi.spyOn(Date, 'now').mockImplementation(() => now() + ((globalThis as any).__shift ?? 0));
    try {
      expect(await watchCalls(request, 'id', { pollMs: 1, waitMs: 15 * 60_000 })).toEqual({ state: 'done', hashes: [H] });
    } finally { vi.restoreAllMocks(); delete (globalThis as any).__shift; }
  });
});

describe('a wallet the user is answering in another app', () => {
  it('the network switch the user confirms after 90 s in the wallet app is not thrown away', async () => {
    vi.useFakeTimers();
    const p = page(); (globalThis as any).document = p.doc;
    let chain = '0x1', answer!: () => void;
    const eth = { request: async ({ method }: { method: string }) => {
      if (method === 'eth_chainId') return chain;
      if (method === 'wallet_switchEthereumChain') { p.hide(); return new Promise((ok) => { answer = () => { chain = '0x2105'; ok(null); }; }); }
      throw new Error(method);
    } };
    let out: unknown = 'pending';
    const run = ensureChain(eth, 8453).then(() => 'ok', (e) => e.message);
    run.then((v) => { out = v; });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(out).toBe('pending');
    p.show(); answer();
    await vi.advanceTimersByTimeAsync(1000);
    expect(out).toBe('ok');
  });
  it('a wallet that never answers still gets the stop after the visible minute', async () => {
    vi.useFakeTimers();
    const p = page(); (globalThis as any).document = p.doc;
    const eth = { request: () => new Promise(() => {}) };
    let out: unknown = 'pending';
    walletAccount(eth).then(() => { out = 'ok'; }, (e) => { out = e.message; });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(out).toBe('pending');
    await vi.advanceTimersByTimeAsync(1000);
    expect(String(out)).toMatch(/has not answered for 60 seconds/);
  });
});
