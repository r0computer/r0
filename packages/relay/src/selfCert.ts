// PHALA-relay2: the enclave relay's TLS key, made at boot inside the enclave and never written to disk. The certificate
// is self-signed (node:crypto has no certificate maker, so the few DER fields are written here): nobody checks it
// against an authority. The SDK and the command line check its public key against the SHA-256 in the quote instead.
import { generateKeyPairSync, randomBytes, sign, createHash, type KeyObject } from 'node:crypto';

const len = (n: number) => n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]);
const tlv = (tag: number, ...body: Buffer[]) => { const b = Buffer.concat(body); return Buffer.concat([Buffer.from([tag]), len(b.length), b]); };
const seq = (...b: Buffer[]) => tlv(0x30, ...b);
const ECDSA_SHA256 = seq(Buffer.from('06082a8648ce3d040302', 'hex'));
const name = (cn: string) => seq(tlv(0x31, seq(Buffer.from('0603550403', 'hex'), tlv(0x0c, Buffer.from(cn)))));
const time = (d: Date) => tlv(0x18, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z')); // GeneralizedTime

export interface BootTls { key: string; cert: string; spkiSha256: string }

/** SHA-256 (hex) of a public key's SubjectPublicKeyInfo DER: what the quote names and what clients compare. */
export function spkiSha256(pub: KeyObject | Buffer): string {
  const der = Buffer.isBuffer(pub) ? pub : pub.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex');
}

/** A fresh P-256 key and a self-signed certificate for it (PEM), valid for ten years from now. */
export function bootTls(cn = 'r0-relay-enclave'): BootTls {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const serial = randomBytes(16); serial[0] &= 0x7f; serial[0] |= 0x01;
  const now = new Date(Date.now() - 3600_000), until = new Date(now.getTime() + 10 * 365 * 86400_000);
  const tbs = seq(tlv(0xa0, tlv(0x02, Buffer.from([2]))), tlv(0x02, serial), ECDSA_SHA256, name(cn), seq(time(now), time(until)), name(cn), spki);
  const sig = sign('sha256', tbs, privateKey);
  const der = seq(tbs, ECDSA_SHA256, tlv(0x03, Buffer.from([0]), sig));
  const pem = (label: string, b: Buffer) => `-----BEGIN ${label}-----\n${b.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END ${label}-----\n`;
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, cert: pem('CERTIFICATE', der), spkiSha256: spkiSha256(spki) };
}
