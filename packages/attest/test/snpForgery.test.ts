// Item 102: the AMD SEV-SNP check must refuse forged evidence. r0's AMD floor (AMD-SB-3059) reads the TCB from the
// report, so a report whose TCB was raised must fail the AMD signature check, not pass the floor.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { X509Certificate, generateKeyPairSync } from 'node:crypto';
import { verifyTinfoilDocument } from '../src/tinfoil.ts';

const fx = (f: string) => readFileSync(new URL(`../../../tests/fixtures/tinfoil/${f}`, import.meta.url), 'utf8');
const doc = JSON.parse(fx('router-doc.json'));
const meta = JSON.parse(fx('router-doc.meta.json'));
const at = new Date(meta.fetchedAt);

const withReport = (change: (r: Uint8Array) => void) => {
  const d = structuredClone(doc);
  const r = new Uint8Array(Buffer.from(d.cpu_evidence.report_base64, 'base64'));
  change(r);
  d.cpu_evidence.report_base64 = Buffer.from(r).toString('base64');
  return JSON.stringify(d);
};
const withVcek = (change: (der: Uint8Array) => void) => {
  const d = structuredClone(doc);
  const c = d.collateral.find((x: any) => x.id === 'cpu-endorsement');
  const der = new Uint8Array(Buffer.from(c.data.vcek_der_base64, 'base64'));
  change(der);
  c.data.vcek_der_base64 = Buffer.from(der).toString('base64');
  return JSON.stringify(d);
};
const check = (document: string) => verifyTinfoilDocument({ host: meta.host, document }, meta.nonce, 'deepseek-v4-1-flash-1214', at);
const status = (v: any, id: string) => v.checks.find((c: any) => c.id === id)?.status;

describe('forged AMD SEV-SNP evidence is refused (item 102)', () => {
  it('the recorded document still verifies its quote (and warns on the AMD floor)', async () => {
    const v = await check(JSON.stringify(doc));
    expect(status(v, 'quote')).toBe('pass');
    expect(status(v, 'amd')).toBe('warn');
  }, 30_000);
  const cases: [string, () => string][] = [
    // every TCB field raised to a value above every AMD floor: reported (0x180), committed (0x1E0), launch (0x1F0)
    ['raised TCB to pass the AMD floor', () => withReport((r) => { for (const o of [0x180, 0x1e0, 0x1f0]) for (let i = 0; i < 8; i++) if (i !== 4 && i !== 5) r[o + i] = Math.max(r[o + i], 0x40); })],
    ['mitigation bits set (launch and current)', () => withReport((r) => { for (const o of [0x1f8, 0x200]) r[o] |= 0xff; r[0x201] |= 0x1f; })],
    ['changed measurement', () => withReport((r) => { r[0x90] ^= 1; })],
    ['changed guest policy (debug bit)', () => withReport((r) => { r[0x08 + 2] ^= 0x08; })],
    ['broken report signature', () => withReport((r) => { r[0x2a0 + 3] ^= 1; })],
    // review 105a: a well-formed certificate carrying another valid P-384 key (a flipped byte made the DER unreadable,
    // which failed for an unrelated reason)
    ['VCEK with a changed public key', () => withVcek((der) => {
      const pub = new X509Certificate(der).publicKey.export({ type: 'spki', format: 'der' }), point = pub.subarray(pub.length - 97);
      const at = Buffer.from(der).indexOf(point), other = generateKeyPairSync('ec', { namedCurve: 'P-384' }).publicKey.export({ type: 'spki', format: 'der' });
      der.set(other.subarray(other.length - 97), at);
      expect(new X509Certificate(der).publicKey.export({ type: 'spki', format: 'der' }).equals(pub)).toBe(false);
    })],
    ['VCEK with a broken AMD signature', () => withVcek((der) => { der[der.length - 5] ^= 1; })],
  ];
  for (const [name, make] of cases) {
    it(name, async () => {
      const v = await check(make());
      expect(v.state).toBe('failed');
      const q: any = v.checks.find((c: any) => c.id === 'quote');
      expect(q?.status).toBe('fail'); // the quote check itself must run and fail
      expect(q.detail).not.toMatch(/malformed|could not interpret|invalid length/i); // for the reason under test, not a parse error
      expect(q.detail).toMatch(name.startsWith('VCEK') ? /certificate.*signature does not verify/i : /report signature.*does not verify under the VCEK/i);
      expect(v.identity).toBeUndefined();
    }, 30_000);
  }
});
