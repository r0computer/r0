// NIGHT-4v: r0 serve on a port that is taken says so in a sentence (it was an unhandled 'error' event and a crash).
import { describe, it, expect } from 'vitest';
import net from 'node:net';
import { serve } from '../src/agent.ts';

const noNet = (async () => { throw new Error('nothing may be sent'); }) as typeof fetch;
describe('NIGHT-4v: a busy port', () => {
  it('rejects with what to do, and a free port still works', async () => {
    const busy = net.createServer(); await new Promise<void>((ok) => busy.listen(0, '127.0.0.1', ok));
    const port = (busy.address() as net.AddressInfo).port;
    try {
      await expect(serve({ api: 'http://127.0.0.1:9/api', fetchImpl: noNet, port })).rejects.toThrow(`port ${port} on this machine is already in use (another r0 serve, or another program). Stop that one, or pick a free port: --port ${port + 1}`);
    } finally { busy.close(); }
    const s = await serve({ api: 'http://127.0.0.1:9/api', fetchImpl: noNet, port: 0 });
    expect((s.address() as net.AddressInfo).port).toBeGreaterThan(0);
    s.close();
  });
});
