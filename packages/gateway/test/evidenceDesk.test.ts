// P6j: evidence for many devices within the provider's limit (one fetch per model and minute).
import { describe, it, expect } from 'vitest';
import { EvidenceDesk, askAgain, retryAfterOf, holdFor, fetchFor, HOLD_MS, FETCH_MS, ANSWER_BY_MS, MIN_HOLD_MS } from '../src/upstream/evidenceDesk.ts';
import { ChutesUpstream, fetchChutesEvidence, CHUTES_BUSY, KEEP_UNCHECKED_MS } from '../src/upstream/chutes.ts';
import { reportNonce } from '../../attest/src/nonceBatch.ts';

const N = (i: number) => i.toString(16).padStart(64, '0');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const setup = (o: { windowMs?: number; holdMs?: number } = {}) => {
  const asked: { nonce: string; at: number }[] = [];
  const desk = new EvidenceDesk({ windowMs: 200, holdMs: 1000, gatherMs: 10, ...o });
  const go = async (nonce: string) => { asked.push({ nonce, at: Date.now() }); return new Response('ev:' + nonce); };
  return { desk, asked, go };
};

describe('evidence desk (P6j)', () => {
  it('one device alone: its own nonce, no proof', async () => {
    const { desk, asked, go } = setup();
    expect(await desk.get('a', N(1), true, go)).toEqual({ ok: true, status: 200, text: 'ev:' + N(1), batch: undefined, n: 0 });
    expect(asked.map((x) => x.nonce)).toEqual([N(1)]);
  });
  it('devices that wait for the same model share one fetch over all their nonces', async () => {
    const { desk, asked, go } = setup();
    await desk.get('a', N(1), true, go);
    const rs = await Promise.all([2, 3, 4].map((i) => desk.get('a', N(i), true, go)));
    expect(asked).toHaveLength(2);
    expect(asked[1].at - asked[0].at).toBeGreaterThanOrEqual(190); // never inside the provider's window
    rs.forEach((r, i) => { expect(r.ok && r.text).toBe('ev:' + asked[1].nonce); expect(r.ok && reportNonce(N(i + 2), r.batch)).toBe(asked[1].nonce); });
  });
  it('models do not wait for each other', async () => {
    const { desk, asked, go } = setup({ windowMs: 60_000 });
    const rs = await Promise.all(['a', 'b', 'c'].map((k, i) => desk.get(k, N(i), true, go)));
    expect(rs.every((r) => r.ok)).toBe(true);
    expect(asked).toHaveLength(3);
  });
  it('a device that cannot check a proof gets its own nonce; others are served in the next window; a second one like it is told when to come back', async () => {
    const { desk, asked, go } = setup();
    const [a, b, c] = await Promise.all([desk.get('a', N(1), false, go), desk.get('a', N(2), true, go), desk.get('a', N(3), false, go)]);
    expect(a).toMatchObject({ ok: true, batch: undefined, text: 'ev:' + N(1) });
    expect(b).toMatchObject({ ok: true, text: 'ev:' + N(2) }); expect(c.ok).toBe(false);
    expect(asked.map((x) => x.nonce)).toEqual([N(1), N(2)]);
  });
  it('nobody is held past the limit: the answer says when to ask again', async () => {
    const { desk, asked, go } = setup({ windowMs: 60_000, holdMs: 100 });
    await desk.get('a', N(1), true, go);
    const r = await desk.get('a', N(2), true, go);
    expect(!r.ok && r.retryAfter).toBeGreaterThan(50); expect(!r.ok && r.retryAfter).toBeLessThanOrEqual(60);
    expect(asked).toHaveLength(1);
  });
  it('a 429 passes the wait on and keeps the desk quiet until then; a network error is a 502, not a hang', async () => {
    const { desk } = setup({ windowMs: 60_000, holdMs: 100 }); let calls = 0;
    const limited = async () => { calls++; return new Response('slow', { status: 429, headers: { 'retry-after': '44' } }); };
    expect(await desk.get('a', N(1), true, limited)).toEqual({ ok: false, retryAfter: 45 });
    expect((await desk.get('a', N(2), true, limited)).ok).toBe(false);
    expect(calls).toBe(1);
    expect(await desk.get('b', N(1), true, async () => { throw new Error('down'); })).toMatchObject({ ok: true, status: 502 });
  });
  it('more than the parallel limit at once: all are answered', async () => {
    const { desk } = setup(); let on = 0, most = 0;
    const slow = async (n: string) => { most = Math.max(most, ++on); await sleep(20); on--; return new Response(n); };
    const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => desk.get('m' + i, N(i), true, slow)));
    expect(rs.every((r) => r.ok)).toBe(true); expect(most).toBe(6);
  });
});

describe('slow evidence (U-slowev)', () => {
  it('a fetch may run until the answer-by time of the longest-waiting device, never less than before', () => {
    expect(fetchFor(0)).toBe(ANSWER_BY_MS);
    expect(fetchFor(11_000)).toBe(39_000); // GLM 5.1 took 31 s at the provider: this fits, 25 s did not
    expect(fetchFor(HOLD_MS)).toBeGreaterThanOrEqual(FETCH_MS);
    expect(fetchFor(ANSWER_BY_MS)).toBe(FETCH_MS);
  });
  it('a model whose last fetch was slow holds devices for a shorter time, so that hold and fetch fit', () => {
    expect(holdFor(undefined)).toBe(HOLD_MS);
    expect(holdFor(5_000)).toBe(HOLD_MS);
    const h = holdFor(31_000);
    expect(h).toBeLessThan(HOLD_MS); expect(h + 31_000).toBeLessThan(ANSWER_BY_MS);
    expect(holdFor(60_000)).toBe(MIN_HOLD_MS);
    for (const took of [0, 10_000, 20_000, 31_000, 45_000]) expect(holdFor(took) + took).toBeLessThanOrEqual(ANSWER_BY_MS);
  });
  it('the fetch is cut off at the answer-by time (a 502, not a hang), and the next device is held for less', async () => {
    const desk = new EvidenceDesk({ windowMs: 0, holdMs: 1000, gatherMs: 1, answerByMs: 30_000 });
    let signals: AbortSignal[] = [];
    const slow = (n: string, signal: AbortSignal) => { signals.push(signal); return new Promise<Response>((ok, no) => { const t = setTimeout(() => ok(new Response(n)), 200); signal.addEventListener('abort', () => { clearTimeout(t); no(signal.reason); }); }); };
    expect(await desk.get('a', N(1), true, slow)).toMatchObject({ ok: true, status: 200 });
    expect(signals[0].aborted).toBe(false);
    // the provider got slower than the devices can wait: cut off with a 502
    const desk2 = new EvidenceDesk({ windowMs: 0, holdMs: 1000, gatherMs: 1, answerByMs: 1 });
    const never = (_n: string, signal: AbortSignal) => new Promise<Response>((_ok, no) => signal.addEventListener('abort', () => no(signal.reason)));
    const t0 = Date.now();
    expect(await desk2.get('b', N(2), true, never)).toMatchObject({ ok: true, status: 502 });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(FETCH_MS - 50); // never less than the old limit
  }, FETCH_MS + 10_000);
  it('the time a fetch took sets the hold of the next devices', async () => {
    let t = 0;
    const desk = new EvidenceDesk({ now: () => t, windowMs: 61_000, holdMs: 28_000, gatherMs: 0, answerByMs: 50_000 });
    const took31 = async (n: string) => { t += 31_000; return new Response(n); };
    expect((await desk.get('m', N(1), true, took31)).ok).toBe(true);
    // window opens 61 s after the start of the fetch, now 31 s later: 30 s to wait; old hold 28 s would keep the device,
    // and 30 + 31 s fetch would pass the web server's limit; the shorter hold sends it away with a time instead
    const r = await desk.get('m', N(2), true, took31);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.retryAfter).toBeGreaterThan(20);
  });
});

describe('shared evidence through the provider code', () => {
  const CH = '567d2b06-2bd7-5df8-9d45-a4164743116c';
  it('the report carries the proof when it was shared, and the wait when it was refused', async () => {
    const desk = new EvidenceDesk({ windowMs: 60_000, holdMs: 100, gatherMs: 10 });
    const f = (async (u: any) => String(u).endsWith('/image_digests') ? new Response('{"items":[]}') : Response.json({ evidence: [{ instance_id: 'a', quote: 'AA==', asked: /nonce=(\w+)/.exec(String(u))![1] }] })) as typeof fetch;
    const body = (r: { body: Uint8Array }) => JSON.parse(new TextDecoder().decode(r.body));
    const [a, b] = await Promise.all([1, 2].map((i) => fetchChutesEvidence(f, CH, 'm', N(i), { desk, batch: true })));
    expect(reportNonce(N(1), body(a).batch)).toBe(body(a).evidence.asked);
    expect(reportNonce(N(2), body(b).batch)).toBe(body(b).evidence.asked);
    const c = await fetchChutesEvidence(f, CH, 'm', N(3), { desk, batch: true });
    expect(c.status).toBe(503); expect(body(c)).toMatchObject({ error: CHUTES_BUSY }); expect(body(c).retryAfter).toBeGreaterThan(50);
  });
  it('the hourly round: a limit is waited out, and never drops a listed model', async () => {
    let limited = false, fetches = 0;
    const f = (async (u: any) => {
      const url = String(u);
      if (url.endsWith('/v1/models')) return Response.json({ data: [{ id: 'Qwen/Q-TEE', chute_id: CH, confidential_compute: true, hugging_face_id: 'Qwen/Q', pricing: {} }] });
      if (url.includes('/e2e/instances/')) return Response.json({ instances: [{ instance_id: '11111111-2222-4333-8444-555555555555', e2e_pubkey: 'AA==', nonces: ['abcdefghij'] }] });
      if (url.includes('/evidence')) { fetches++; return limited ? new Response('', { status: 429, headers: { 'retry-after': '1' } }) : Response.json({ evidence: [{ instance_id: '11111111-2222-4333-8444-555555555555', quote: 'AA==' }] }); }
      return Response.json({ items: [] });
    }) as typeof fetch;
    const ok = { state: 'degraded', checks: ['fresh', 'binding', 'gpu'].map((id) => ({ id, status: 'pass' })) } as any;
    const up = new ChutesUpstream('k', async () => ok, f, Date.now, new EvidenceDesk({ windowMs: 0, gatherMs: 1 }));
    await up.refresh(); expect(up.models()).toHaveLength(1);
    limited = true; fetches = 0;
    await up.refresh(); expect(up.models()).toHaveLength(1); expect(fetches).toBeGreaterThanOrEqual(2);
  }, 15_000);
  it('the hourly round: one failed fetch is tried again; a model whose evidence stays away goes after KEEP_UNCHECKED_MS', async () => {
    let fails = 1; const clock = { t: Date.parse('2026-12-22T00:00:00Z') };
    const f = (async (u: any) => {
      const url = String(u);
      if (url.endsWith('/v1/models')) return Response.json({ data: ['A', 'B'].map((x, i) => ({ id: `Qwen/${x}-TEE`, chute_id: CH.slice(0, -1) + i, confidential_compute: true, hugging_face_id: 'Qwen/' + x, pricing: {} })) });
      if (url.includes('/e2e/instances/')) return Response.json({ instances: [{ instance_id: '11111111-2222-4333-8444-555555555555', e2e_pubkey: 'AA==', nonces: ['abcdefghij'] }] });
      if (url.includes('/evidence')) { if (url.includes(CH.slice(0, -1) + '0/') && fails-- > 0) throw new Error('timeout'); return Response.json({ evidence: [{ instance_id: '11111111-2222-4333-8444-555555555555', quote: 'AA==' }] }); }
      return Response.json({ items: [] });
    }) as typeof fetch;
    const up = new ChutesUpstream('k', async () => ({ state: 'degraded', checks: ['fresh', 'binding', 'gpu'].map((id) => ({ id, status: 'pass' })) }) as any, f, () => clock.t, new EvidenceDesk({ windowMs: 0, gatherMs: 1 }));
    await up.refresh(); expect(up.models().map((m) => m.id).sort()).toEqual(['chutes/Qwen/A-TEE', 'chutes/Qwen/B-TEE']);
    // self-audit 2026-12-22: evidence that stays away is not a failed check (as at NEAR and Tinfoil): the model stays,
    // but not longer than KEEP_UNCHECKED_MS after its last passed check
    fails = 2; clock.t += 3600_000;
    await up.refresh(); expect(up.models().map((m) => m.id).sort()).toEqual(['chutes/Qwen/A-TEE', 'chutes/Qwen/B-TEE']);
    fails = 2; clock.t += KEEP_UNCHECKED_MS;
    await up.refresh(); expect(up.models().map((m) => m.id)).toEqual(['chutes/Qwen/B-TEE']);
  });
});

describe('waiting as told (P6j)', () => {
  it('waits as told and asks again, at most twice', async () => {
    const waits: number[] = []; const sl = async (ms: number) => { waits.push(ms); };
    expect(retryAfterOf({ status: 503, body: new TextEncoder().encode('{"retryAfter":7}') })).toBe(7);
    expect(retryAfterOf({ status: 502, body: new TextEncoder().encode('{"retryAfter":7}') })).toBeUndefined();
    let k = 0; const busy = { status: 503, body: new TextEncoder().encode('{"retryAfter":2}') }, fine = { status: 200, body: new Uint8Array() };
    expect(await askAgain(async () => (k++ < 1 ? busy : fine), sl)).toBe(fine);
    expect(await askAgain(async () => busy, sl)).toBe(busy);
    expect(waits).toEqual([2000, 2000, 2000]);
  });
});
