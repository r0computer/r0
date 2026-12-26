// NIGHT-4s: a call stopped by the caller's own signal is an AbortError of type 'aborted', not a 502 r0_error.
import { describe, it, expect } from 'vitest';
import { R0Error, stoppedError, chunks } from '../src/client.ts';

const sse = (events: string[]) => new ReadableStream<Uint8Array>({ start(c) { for (const e of events) c.enqueue(new TextEncoder().encode(`data: ${e}\n\n`)); c.close(); } });
const chunk = (t: string) => JSON.stringify({ choices: [{ index: 0, delta: { content: t }, finish_reason: null }] });
const fin = JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });

describe('NIGHT-4s: stopped by the caller', () => {
  it('names an abort and a timeout, with no status', () => {
    const ac = new AbortController(); ac.abort();
    const e = stoppedError(ac.signal, 'stopped; nothing was sent');
    expect(e).toBeInstanceOf(R0Error);
    expect([e.name, e.type, e.code, e.status, e.message]).toEqual(['AbortError', 'aborted', 'aborted', undefined, 'stopped by your abort signal; nothing was sent']);
    const t = stoppedError(AbortSignal.abort(new DOMException('t', 'TimeoutError')), 'socket closed');
    expect([t.code, t.message]).toEqual(['timeout', 'stopped: your timeout signal ran out; the request may have reached the model already']);
  });
  it('a stream whose signal fired throws instead of ending as if whole', async () => {
    const ac = new AbortController(), got: string[] = [];
    const run = async () => { for await (const c of chunks(sse([chunk('a'), chunk('b'), fin, '[DONE]']), new AbortController(), ac.signal)) { got.push((c as any).choices[0].delta.content ?? ''); ac.abort(); } };
    await expect(run()).rejects.toMatchObject({ name: 'AbortError', type: 'aborted', code: 'aborted' });
    expect(got).toEqual(['a']);
  });
  it('an error event after the abort is the abort, not an r0 failure', async () => {
    const ac = new AbortController(); ac.abort();
    const it2 = chunks(sse([JSON.stringify({ error: { message: 'stopped; nothing was sent', type: 'r0_error' } }), '[DONE]']), new AbortController(), ac.signal);
    await expect(it2.next()).rejects.toMatchObject({ type: 'aborted', message: 'stopped by your abort signal; nothing was sent' });
  });
  it('without a signal, streams and errors are as before', async () => {
    const out: unknown[] = [];
    for await (const c of chunks(sse([chunk('a'), fin, '[DONE]']), new AbortController())) out.push(c);
    expect(out.length).toBe(2);
    await expect(chunks(sse([chunk('a')]), new AbortController()).next().then(() => chunks(sse([chunk('a')]), new AbortController())).then(async (g) => { for await (const _ of g); })).rejects.toMatchObject({ message: 'the answer ended early', type: 'r0_error' });
  });
});
