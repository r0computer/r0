import { describe, it, expect } from 'vitest';
import { watchTlsOnce } from '../src/tlsWatch.ts';
import { setLogSink } from '../src/log.ts';

describe('TLS certificate watch (item 121)', () => {
  it('logs each new certificate once, with its key and expiry, and logs nothing when the probe fails', async () => {
    const lines: any[] = []; setLogSink((l) => lines.push(l));
    const added: [string, string, string?][] = [];
    const seen = new Set<string>();
    const add = (k: 'tls-cert', v: string, n?: string) => { if (seen.has(v)) return false; seen.add(v); added.push([k, v, n]); return true; };
    const cert = { host: 'app.example', certSha256: 'a'.repeat(64), spkiSha256: 'b'.repeat(64), notAfter: '2027-03-18T22:42:43.000Z' };
    expect(await watchTlsOnce('app.example', add, async () => cert)).toBe(true);
    expect(await watchTlsOnce('app.example', add, async () => cert)).toBe(false);
    expect(added).toEqual([['tls-cert', 'a'.repeat(64), `key ${'b'.repeat(64)} until 2027-03-18`]]);
    expect(await watchTlsOnce('app.example', add, async () => { throw new Error('self-signed certificate'); })).toBe(false);
    expect(added.length).toBe(1);
    expect(JSON.stringify(lines)).toMatch(/tls_probe_failed/);
    expect(JSON.stringify(lines)).not.toMatch(/self-signed|app\.example/);
  });
});
