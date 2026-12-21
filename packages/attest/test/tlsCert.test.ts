import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { X509Certificate } from 'node:crypto';
import { tlsCertCheck, certNote, judgeIssuances, cannotJudge } from '../src/tlsCert.ts';
import { certInfo } from '../src/tlsProbe.node.ts';
import type { KeyLogEntry } from '../src/tlog.ts';

// The certificate app.r0.computer served on 2026-12-20; the expected hashes are the ones Cert Spotter's CT index
// gave for it (cert_sha256, pubkey_sha256), an independent computation.
const pem = fs.readFileSync(new URL('./fixtures/app-r0-cert-2026-12-18.pem', import.meta.url), 'utf8');
const CERT = 'dffba40436095d5015a2adc46485c1bccf8d040ecd7339c07477ea88407925c5';
const SPKI = '27c305347fa899180601e504cf2eda279b1901f8a72506ddaa18cc69944b3d7c';
const entry = (value: string): KeyLogEntry => ({ v: 1, kind: 'tls-cert', value, at: '2026-12-20T08:00:00Z' });

describe('TLS certificates in the key log (item 121)', () => {
  it('hashes a certificate the way CT monitors do', () => {
    const c = certInfo(new Uint8Array(new X509Certificate(pem).raw), 'app.r0.computer');
    expect(c.certSha256).toBe(CERT);
    expect(c.spkiSha256).toBe(SPKI);
    expect(c.notAfter.slice(0, 10)).toBe('2027-03-18');
    expect(certNote(c).length).toBeLessThanOrEqual(120);
  });
  it('passes a logged certificate, warns on an unknown one, skips without a connection', () => {
    const c = { host: 'app.r0.computer', certSha256: CERT, spkiSha256: SPKI, notAfter: '2027-03-18T22:42:43.000Z' };
    expect(tlsCertCheck(c, [entry(CERT)], 'me').status).toBe('pass');
    const other = tlsCertCheck({ ...c, certSha256: 'ab'.repeat(32) }, [entry(CERT)], 'me');
    expect(other.status).toBe('warn');
    expect(other.detail).toMatch(/not in r0's key log[\s\S]*r0 certs/);
    // a download entry with the same value does not count: only tls-cert entries do
    expect(tlsCertCheck(c, [{ ...entry(CERT), kind: 'download' }], 'me').detail).toMatch(/has not logged any TLS certificate/);
    expect(tlsCertCheck(undefined, [entry(CERT)], 'me', 'plain HTTP').status).toBe('skip');
    expect(tlsCertCheck({ ...c, certSha256: 'nope' }, [entry(CERT)], 'me').status).toBe('warn');
  });
});

describe('CT issuances against the key log (item 122, review 124)', () => {
  const NOW = Date.parse('2026-12-20T09:00:00Z');
  const log: KeyLogEntry[] = [{ v: 1, kind: 'tls-cert', value: CERT, at: '2026-12-20T08:00:00Z', note: `key ${SPKI} until 2027-03-18` }];
  it('marks logged, own-key, expired and foreign certificates; a backdated start date does not pass', () => {
    const j = judgeIssuances([
      { cert_sha256: CERT.toUpperCase(), pubkey_sha256: SPKI, not_before: '2026-12-18T22:42:44Z', not_after: '2027-03-18T22:42:43Z' },
      { cert_sha256: '11'.repeat(32), pubkey_sha256: SPKI, not_before: '2027-02-01T00:00:00Z' },
      { cert_sha256: '22'.repeat(32), pubkey_sha256: '33'.repeat(32), not_before: '2026-09-01T00:00:00Z', not_after: '2026-11-30T00:00:00Z' },
      { cert_sha256: '44'.repeat(32), pubkey_sha256: '55'.repeat(32), not_before: '2026-01-01T00:00:00Z', not_after: '2027-01-01T00:00:00Z', dns_names: ['*.r0.computer'] },
      { nonsense: true } as any, null as any,
    ], log, NOW);
    expect(j.map((x) => x.status)).toEqual(['logged', 'own-key', 'expired', 'not-r0']);
    expect(cannotJudge(j, log)).toBeUndefined();
    // a recent foreign certificate says r0 may not serve its renewal yet
    expect(judgeIssuances([{ cert_sha256: '66'.repeat(32), not_before: '2026-12-20T06:00:00Z' }], log, NOW)[0].detail).toMatch(/last two days/);
    // a key named only in a non-tls entry's note does not count
    expect(judgeIssuances([{ cert_sha256: '66'.repeat(32), pubkey_sha256: '88'.repeat(32), not_before: '2027-01-01T00:00:00Z' }], [{ v: 1, kind: 'download', value: 'x', at: '2026-12-20T00:00:00Z', note: `key ${'88'.repeat(32)}` }], NOW).map((x) => x.status)).toEqual(['not-r0']);
  });
  it('cannot judge without logged certificates, with an empty list, or when none found is r0\'s', () => {
    expect(cannotJudge([], [])).toMatch(/not logged any/);
    expect(cannotJudge([], log)).toMatch(/no certificate/);
    expect(cannotJudge(judgeIssuances([{ cert_sha256: '22'.repeat(32), not_after: '2026-01-01T00:00:00Z' }], log, NOW), log)).toMatch(/none of the certificates/);
  });
  it('a certificate that could not be read on HTTPS is a warning, not a skip', () => {
    expect(tlsCertCheck(undefined, log, 'me', 'reset', true).status).toBe('warn');
  });
});
