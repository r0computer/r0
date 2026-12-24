// Items 81-82: what r0 reads from NVIDIA's signed per-GPU results, tested with tokens signed under a test-only chain
// (fixtures/test-nras-chain.json, passed as the pinned certificate; the real NVIDIA pin is untouched).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { verifyNrasResponse } from '../src/nvidia.ts';
import { bytesToHex, enc } from '../src/bytes.ts';

const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/test-nras-chain.json', import.meta.url), 'utf8'));
const NONCE = 'ab'.repeat(32);
// SA-timebomb: a fixed time before the driver bulletin's warnFrom day (2027-01-15), inside the fixture chain's validity.
const NOW = Math.floor(Date.parse('2027-01-01T00:00:00Z') / 1000);
const b64u = (b: Uint8Array | string) => Buffer.from(b).toString('base64url');
const key = crypto.subtle.importKey('pkcs8', Buffer.from(fx.leafPkcs8B64, 'base64'), { name: 'ECDSA', namedCurve: 'P-384' }, false, ['sign']);
async function jwt(claims: object) {
  const h = b64u(JSON.stringify({ alg: 'ES384', kid: 'test' })), p = b64u(JSON.stringify({ iss: 'https://nras.attestation.nvidia.com', nbf: NOW - 10, exp: NOW + 3600, ...claims }));
  const s = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-384' }, await key, enc.encode(h + '.' + p)));
  return `${h}.${p}.${b64u(s)}`;
}
const jwks = { keys: [{ kid: 'test', x5c: [fx.leafB64, fx.caB64] }] };
const gpu = (i: number, extra: object = {}) => ({ eat_nonce: NONCE, measres: 'success', dbgstat: 'disabled', secboot: true, 'x-nvidia-gpu-attestation-report-nonce-match': true, hwmodel: 'GH100', ueid: String(1000 + i), 'x-nvidia-gpu-driver-version': '595.58.03', 'x-nvidia-gpu-vbios-version': '96.00.CF.00.02', 'x-nvidia-attestation-warning': null, ...extra });
async function response(gpus: object[]) {
  const toks: Record<string, string> = {};
  for (let i = 0; i < gpus.length; i++) toks[`GPU-${i}`] = await jwt(gpus[i]);
  const submods = Object.fromEntries(Object.entries(toks).map(([n, t]) => [n, ['DIGEST', ['SHA256', bytesToHex(sha256(enc.encode(t)))]]]));
  return [['JWT', await jwt({ 'x-nvidia-overall-att-result': true, eat_nonce: NONCE, submods })], toks];
}
const check = async (gpus: object[]) => verifyNrasResponse(await response(gpus), jwks, NONCE, NOW, [fx.caB64]);

describe('NVIDIA per-GPU claims (items 81-82)', () => {
  it('eight different GPUs without a warning: verified, and the detail says they are distinct', async () => {
    const v = await check(Array.from({ length: 8 }, (_, i) => gpu(i)));
    expect(v.ok).toBe(true);
    expect(v.warn).toBeFalsy();
    expect(v.detail).toMatch(/^8 GPUs \(8 distinct devices\): /);
  });
  it('a certificate on hold (NVIDIA attestation warning) makes the GPU check a warning that names the GPU', async () => {
    const v = await check([gpu(0), gpu(1, { 'x-nvidia-attestation-warning': 'Certificate revoked with reason CERT_HOLD' }), gpu(2)]);
    expect(v.ok).toBe(true);
    expect(v.warn).toBe(true);
    expect(v.detail).toMatch(/^NVIDIA flagged a certificate on hold for GPU-1 \(Certificate revoked with reason CERT_HOLD\); 3 GPUs/);
    const t = await check([gpu(0, { 'x-nvidia-attestation-warning': true })]);
    expect(t.warn).toBe(true);
    const odd = await check([gpu(0, { 'x-nvidia-attestation-warning': 'x'.repeat(500) })]);
    expect(odd.warn).toBe(true);
    expect(odd.detail).not.toMatch(/xxxx/); // long or odd text is not repeated
  });
  it('two results for the same device fail: one GPU cannot be counted twice', async () => {
    const v = await check([gpu(0), gpu(1), gpu(2, { ueid: '1000' })]);
    expect(v.ok).toBe(false);
    expect(v.detail).toMatch(/GPU-2 and GPU-0 are the same GPU/);
  });
  it('results without a device id still verify, without claiming they are distinct', async () => {
    const v = await check([gpu(0, { ueid: undefined }), gpu(1, { ueid: undefined })]);
    expect(v.ok).toBe(true);
    expect(v.detail).toMatch(/^2 GPUs: /);
  });
});
