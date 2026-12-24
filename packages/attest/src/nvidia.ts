// NVIDIA GPU attestation via NVIDIA Remote Attestation Service (NRAS).
// The r0 gateway only forwards the GPU evidence to NRAS (NRAS has no CORS); the browser verifies NVIDIA's signed
// EAT tokens itself, so the gateway cannot forge a "GPU verified" result.
// Trust anchor: pinned "NVIDIA Attestation Service GPU Intermediate 004" certificate (issued by
// "NVIDIA Attestation Service CA 001", valid until 2029-12-08), sha256 2df8907c...5175.
import { parseCert, verifyCertSignature } from './der.ts';
import { NOT_BEFORE_SLACK_S } from './clockSlack.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { b64decode, b64urlDecode, bytesToHex, dec, enc, equalBytes } from './bytes.ts';
import type { GpuVerdict, GpuFirmware } from './near.ts';
import { driverAdvisoryNote, driverWarnings } from './driverAdvisories.ts';

export const NVIDIA_INTERMEDIATE_B64 = 'MIIDjjCCAxWgAwIBAgIUX+djej7sXIvcZ8Ym8KJF8WsI3UMwCgYIKoZIzj0EAwMwVjELMAkGA1UEBhMCVVMxGzAZBgNVBAoMEk5WSURJQSBDb3Jwb3JhdGlvbjEqMCgGA1UEAwwhTlZJRElBIEF0dGVzdGF0aW9uIFNlcnZpY2UgQ0EgMDAxMB4XDTI1MTIwODAwMDAwMFoXDTI5MTIwODAwMDAwMFowZDE4MDYGA1UEAwwvTlZJRElBIEF0dGVzdGF0aW9uIFNlcnZpY2UgR1BVIEludGVybWVkaWF0ZSAwMDQxGzAZBgNVBAoMEk5WSURJQSBDb3Jwb3JhdGlvbjELMAkGA1UEBhMCVVMwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQDCmOUQzlKU+iKzdXwJZBpjIwkO2ZhrbeevIScmqL6QdkZMdj9FKxFResOdPoJA0IxMDwYFMy87MIJYV/hRAo9ut6q0OZiZwPFSfxqN+ZcDyFMkYEnHvMgFaSuYxMiNWm9WcOcOih8FdX0s8qmkHq+NM48l8R7VNhX0HB2IZ2mxp4nH/dxpFcbpRavaECEvLqbUSvSNAmg+xNCCVsihKPF/rksGZK1wky6E8HcydYxydK2MP95dc5Ovqq80COxCPgsjgUN/JT9Gr9iNXaof9W2ZKqasCjADRfITS7N9SQsp7Jv6UudT5tFbFKp7gCKwpjjUgQEUo3JkWTHiBuRrBZWFAgMBAAGjgecwgeQwDwYDVR0TAQH/BAUwAwEB/zAOBgNVHQ8BAf8EBAMCAQYwSAYDVR0fBEEwPzA9oDugOYY3aHR0cDovL2NybC5uZGlzLm52aWRpYS5jb20vY3JsLW5yYXMvbnYtbnJhcy1sMS1yb290LmNybDA3BggrBgEFBQcBAQQrMCkwJwYIKwYBBQUHMAGGG2h0dHA6Ly9vY3NwLm5kaXMubnZpZGlhLmNvbTAdBgNVHQ4EFgQU+qgA049NpzpcZ2zfUTukavKMrt0wHwYDVR0jBBgwFoAUvgpv7XnCSKqKNwsm9oU3MWxyBL8wCgYIKoZIzj0EAwMDZwAwZAIwEaF8qbwlAoAWNm7WNnqdECSs9uQxqQkl1eQLKJIVEC+XsHTL2SGBrbUGlLX89zf/AjAL0Xav/uW7dMhqSqqE86RiojGbZR5jRNtWAJIw/YH9yBAJ5ktCAqSSfrJ4qjzf48U=';

interface Jwk { kid: string; x5c: string[] }

async function verifyJwt(token: string, jwks: { keys: Jwk[] }, pinned: Uint8Array[], now: number): Promise<any> {
  const [h, p, s] = token.split('.');
  const header = JSON.parse(dec.decode(b64urlDecode(h)));
  if (header.alg !== 'ES384') throw new Error('unexpected JWT alg ' + header.alg);
  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  if (!jwk || !jwk.x5c?.length) throw new Error('NVIDIA signed with a key that is not in its published key set yet (NVIDIA mints a new key every few minutes; try again in a minute)');
  const chain = jwk.x5c.map((c) => b64decode(c));
  const top = chain[chain.length - 1];
  if (!pinned.some((pn) => equalBytes(pn, top))) throw new Error('key not issued under the pinned NVIDIA certificate');
  if (chain.length !== 2) throw new Error('unexpected NVIDIA certificate chain length');
  const leaf = parseCert(chain[0]);
  const issuer = parseCert(chain[1]);
  // SA-clock: NVIDIA mints a short-lived key every few minutes, so a device clock a few minutes slow saw it as "not yet
  // valid". Expiry is judged at the device's time; the start date may be up to NOT_BEFORE_SLACK_S after it (the nonce
  // proves the token is fresh).
  const nowMs = now * 1000;
  if (nowMs > leaf.notAfter.getTime()) throw new Error('NVIDIA key certificate expired');
  if (nowMs + NOT_BEFORE_SLACK_S * 1000 < leaf.notBefore.getTime()) throw new Error('NVIDIA key certificate not yet valid');
  const at = new Date(Math.max(nowMs, leaf.notBefore.getTime()));
  if (!(await verifyCertSignature(leaf, issuer.spki, at))) throw new Error('NVIDIA key certificate signature/validity invalid');
  const pub = await crypto.subtle.importKey('spki', leaf.spki.slice() as any, { name: 'ECDSA', namedCurve: 'P-384' }, false, ['verify']);
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-384' }, pub, b64urlDecode(s) as any, enc.encode(h + '.' + p) as any);
  if (!ok) throw new Error('NVIDIA token signature invalid');
  const claims = JSON.parse(dec.decode(b64urlDecode(p)));
  if (claims.iss !== 'https://nras.attestation.nvidia.com') throw new Error('unexpected issuer');
  if (typeof claims.exp === 'number' && now > claims.exp + 60) throw new Error('NVIDIA token expired');
  if (typeof claims.nbf === 'number' && now + NOT_BEFORE_SLACK_S < claims.nbf) throw new Error('NVIDIA token not yet valid');
  return claims;
}

/** Verifies the raw NRAS v3 response ([["JWT", overall], {"GPU-0": jwt, ...}]) for our nonce. */
export async function verifyNrasResponse(resp: any, jwks: { keys: Jwk[] }, nonce: string, now = Date.now() / 1000, pinnedB64 = [NVIDIA_INTERMEDIATE_B64]): Promise<GpuVerdict> {
  const pinned = pinnedB64.map(b64decode);
  if (!Array.isArray(resp) || resp[0]?.[0] !== 'JWT') return { ok: false, by: 'NVIDIA NRAS', detail: 'unexpected NRAS response' };
  const overall = await verifyJwt(resp[0][1], jwks, pinned, now);
  if (overall['x-nvidia-overall-att-result'] !== true) return { ok: false, by: 'NVIDIA NRAS', detail: 'NVIDIA reports attestation failure' };
  const gpus = Object.entries(resp[1] ?? {}) as [string, string][];
  if (!gpus.length) return { ok: false, by: 'NVIDIA NRAS', detail: 'no per-GPU results' };
  const firmware: GpuFirmware[] = [];
  const str = (v: unknown) => (typeof v === 'string' && /^[\x20-\x7e]{1,64}$/.test(v) ? v : undefined);
  const devices = new Map<string, string>(); // ueid -> first GPU name (item 82)
  const warnings: string[] = []; // item 81
  for (const [name, tok] of gpus) {
    const want = overall.submods?.[name]?.[1]?.[1];
    if (!want || bytesToHex(sha256(enc.encode(tok))) !== want) throw new Error(name + ' token not covered by overall result');
    const c = await verifyJwt(tok, jwks, pinned, now);
    if (c.eat_nonce?.toLowerCase() !== nonce.toLowerCase()) return { ok: false, by: 'NVIDIA NRAS', detail: name + ': nonce mismatch' };
    if (c.measres !== 'success' || c.dbgstat !== 'disabled' || c.secboot !== true || c['x-nvidia-gpu-attestation-report-nonce-match'] !== true)
      return { ok: false, by: 'NVIDIA NRAS', detail: name + ': measurements/secure boot/debug check failed' };
    // Item 82: each result must be a different physical GPU, so one GPU's evidence cannot be counted several times.
    const ueid = typeof c.ueid === 'string' || typeof c.ueid === 'number' ? String(c.ueid) : undefined;
    if (ueid) {
      const first = devices.get(ueid);
      if (first) return { ok: false, by: 'NVIDIA NRAS', detail: `${name.slice(0, 16)} and ${first.slice(0, 16)} are the same GPU (same device id), so fewer GPUs were attested than reported` };
      devices.set(ueid, name);
    }
    // Item 81: NVIDIA sets this when a certificate in the GPU's chain is on hold (revoked with reason CERT_HOLD).
    const w = c['x-nvidia-attestation-warning'];
    if (w !== undefined && w !== null && w !== false && w !== '' && w !== 'None') warnings.push(`${name.slice(0, 16)}${typeof w === 'string' && /^[\x20-\x7e]{1,120}$/.test(w) ? ` (${w})` : ''}`);
    firmware.push({ gpu: name.slice(0, 16), model: str(c.hwmodel), driver: str(c['x-nvidia-gpu-driver-version']), vbios: str(c['x-nvidia-gpu-vbios-version']) });
  }
  const distinct = devices.size === gpus.length ? ` (${gpus.length} distinct devices)` : '';
  const detail = `${gpus.length} GPUs${distinct}: measurements match NVIDIA reference values, secure boot on, debug off${firmwareSummary(firmware)}${driverAdvisoryNote(firmware, undefined, now)}`;
  // U-nvdrv-date: a driver without a bulletin's fix is a warning from the bulletin's warnFrom day
  const drv = driverWarnings(firmware, undefined, now);
  const why = [...(warnings.length ? [`NVIDIA flagged a certificate on hold for ${warnings.join(', ')}`] : []), ...(drv.length ? [`GPU driver without NVIDIA's fix for ${drv.join(', ')}`] : [])];
  if (why.length) return { ok: true, warn: true, by: 'NVIDIA NRAS (signature checked on your device)', detail: `${why.join('; ')}; ${detail}`, firmware };
  return { ok: true, by: 'NVIDIA NRAS (signature checked on your device)', detail, firmware };
}

/** U-nras: NVIDIA mints a new short-lived signing key every 20-30 minutes, so a cached key set can lag behind the
 *  token NRAS just signed. Returns the key ids the response's tokens name that `jwks` lacks (empty if none or if the
 *  response is not a token list; the verifier rejects malformed input itself). Only key ids are read here: trust
 *  still comes from the pinned NVIDIA CA certificate when the token is verified. */
export function missingNrasKids(resp: unknown, jwks: unknown): string[] {
  if (!Array.isArray(resp) || resp[0]?.[0] !== 'JWT') return [];
  const have = new Set(Array.isArray((jwks as any)?.keys) ? (jwks as any).keys.map((k: any) => k?.kid) : []);
  const toks = [resp[0][1], ...Object.values(resp[1] && typeof resp[1] === 'object' ? resp[1] : {})];
  const out = new Set<string>();
  for (const t of toks) {
    if (typeof t !== 'string') continue;
    try {
      const kid = JSON.parse(dec.decode(b64urlDecode(t.split('.')[0]))).kid;
      if (typeof kid === 'string' && NRAS_KID.test(kid) && !have.has(kid)) out.add(kid);
    } catch { /* malformed: the verifier fails it */ }
  }
  return [...out];
}
export const NRAS_KID = /^[A-Za-z0-9._-]{1,128}$/;

export { DRIVER_ADVISORIES, driverFixed, driverAdvisoryNote, driverWarnings, driverWarns, type DriverAdvisory } from './driverAdvisories.ts';

/** "; driver 570.x, VBIOS 96.x" (or "; drivers differ: ..." when the GPUs do not all run the same firmware). */
export function firmwareSummary(fw: GpuFirmware[]): string {
  const key = (f: GpuFirmware) => `driver ${f.driver ?? '?'}, VBIOS ${f.vbios ?? '?'}`;
  const kinds = [...new Set(fw.map(key))];
  return !kinds.length ? '' : kinds.length === 1 ? `; ${kinds[0]}` : `; GPUs differ: ${kinds.join(' / ')}`;
}

/** Item 73: NVIDIA has announced that its attestation service will require an API key. When it refuses for that
 *  reason, say exactly that instead of a generic error. */
/** U-nraskey: every refusal by NVIDIA's service starts with this, so the app and the SDK can tell it from a failed
 *  enclave: the model is "not checked yet" and nothing is sent until NVIDIA checks the GPUs again. */
export const NRAS_REFUSED = "NVIDIA's check service refused r0";
export const NRAS_KEY_REQUIRED = `${NRAS_REFUSED}: it now asks for an API key and r0 has none set, so the GPUs are not checked yet`;
export const NRAS_KEY_REJECTED = `${NRAS_REFUSED}: it did not accept r0's API key, so the GPUs are not checked yet`;
export function nrasRefusal(status: number, body: unknown): Error | undefined {
  const code = body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined;
  if (code === 'nras-key-rejected') return new Error(NRAS_KEY_REJECTED);
  if (code === 'nras-key-required' || status === 401 || status === 403) return new Error(NRAS_KEY_REQUIRED);
  return undefined;
}
/** For callers that reach NVIDIA themselves (gateway, CLI --direct) and know whether they sent a key. */
export function nrasRefusalFor(status: number, sentKey: boolean): Error | undefined {
  return status === 401 || status === 403 ? new Error(sentKey ? NRAS_KEY_REJECTED : NRAS_KEY_REQUIRED) : undefined;
}

/** U-nraskey: NVIDIA's signing key set comes from the same service, so a refusal there is the same "refused r0"
 *  (the GPUs are not checked yet), never a token that fails its signature check. Anything else that is not a key
 *  set is "could not check". Returns the key set. */
export function nrasKeysAnswer(status: number, body: unknown, refusal: (e: Error) => Error = (e) => e): unknown {
  const e = nrasRefusal(status, body);
  if (e) throw refusal(e);
  if (status !== 200 || !body || typeof body !== 'object' || !Array.isArray((body as { keys?: unknown }).keys)) throw new Error(`NVIDIA's key set unavailable (${status})`);
  return body;
}

/** U-nraskey: a GPU check that only warned because NVIDIA refused r0 is "not checked", never "partly verified":
 *  turns such a result into a failed one that says why (nothing is sent), and returns that reason. A result with any
 *  real failure is left as it is (it already says "not verified"). Never applies to a GPU check that passed or failed. */
export function nrasNotChecked(v: { state: string; summary: string; checks: { id: string; status: string; detail?: string }[] }): string | undefined {
  const gpu = v.checks.find((c) => c.id === 'gpu' && c.status === 'warn' && (c.detail ?? '').includes(NRAS_REFUSED));
  if (!gpu || v.state === 'failed' || v.state === 'demo') return undefined;
  const why = (gpu.detail ?? '').slice((gpu.detail ?? '').indexOf(NRAS_REFUSED));
  v.state = 'failed';
  v.summary = `Not checked yet: ${why}`;
  return why;
}

/** Item 74a: what to hand the NRAS verifier for an HTTP answer. "Could not check" (thrown, so the GPU check is a
 *  warning) only when the service refused for lack of an API key or was down (5xx, which a hostile relay could fake
 *  no better than by dropping the connection). Any other non-200 answer, such as a 400 rejecting the evidence, goes to
 *  the verifier, which fails it: an NVIDIA rejection must stop sending, not turn into a warning. */
export function nrasAnswer(status: number, body: unknown, refusal: (e: Error) => Error = (e) => e): unknown {
  if (status === 200) return body;
  const e = nrasRefusal(status, body);
  if (e) throw refusal(e);
  if (status >= 500) throw new Error(`GPU attestation service unavailable (${status})`);
  return body ?? null;
}

/** For verifiers that fetch NVIDIA's key set straight from NVIDIA (gateway, CLI --direct): fetched in parallel with
 *  the evidence post, the set can predate the key that signed the answer, so fetch it once more if a key is missing. */
export async function freshNrasKeys(resp: unknown, jwks: unknown, refetch: () => Promise<unknown>): Promise<any> {
  return missingNrasKids(resp, jwks).length ? refetch().catch((e) => { if (String(e?.message).startsWith(NRAS_REFUSED)) throw e; return jwks; }) : jwks;
}

/** GPU verifier that posts evidence through an r0 gateway endpoint. */
export function nrasViaGateway(gatewayBase: string, fetchImpl: typeof fetch = fetch) {
  return async (payload: string, nonce: string): Promise<GpuVerdict> => {
    const [r, k] = await Promise.all([
      fetchImpl(gatewayBase + '/attest/nras', { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload }),
      fetchImpl(gatewayBase + '/attest/nras-jwks'),
    ]);
    const body = await r.json().catch(() => undefined);
    const response = nrasAnswer(r.status, body);
    let jwks = nrasKeysAnswer(k.status, await k.json().catch(() => undefined));
    const miss = missingNrasKids(response, jwks);
    if (miss.length) {
      const k2 = await fetchImpl(gatewayBase + '/attest/nras-jwks?kid=' + encodeURIComponent(miss[0]));
      const b2 = await k2.json().catch(() => undefined);
      if (nrasRefusal(k2.status, b2)) nrasKeysAnswer(k2.status, b2);
      if (k2.ok) jwks = b2;
    }
    return verifyNrasResponse(response, jwks as { keys: Jwk[] }, nonce);
  };
}
