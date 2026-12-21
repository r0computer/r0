// Tiny DER reader: just enough X.509 to check one certificate signature with WebCrypto.
export interface Tlv { tag: number; start: number; hdrLen: number; len: number; end: number }

export function readTlv(b: Uint8Array, o: number): Tlv {
  const tag = b[o];
  let len = b[o + 1], hdr = 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n < 1 || n > 4) throw new Error('der: bad length');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + b[o + 2 + i];
    hdr += n;
  }
  if (o + hdr + len > b.length) throw new Error('der: truncated');
  return { tag, start: o, hdrLen: hdr, len, end: o + hdr + len };
}

export function children(b: Uint8Array, t: Tlv): Tlv[] {
  const out: Tlv[] = [];
  for (let o = t.start + t.hdrLen; o < t.end;) { const c = readTlv(b, o); out.push(c); o = c.end; }
  return out;
}

const OID_SHA256_RSA = '2a864886f70d01010b', OID_SHA384_RSA = '2a864886f70d01010c', OID_ECDSA_SHA384 = '2a8648ce3d040303', OID_ECDSA_SHA256 = '2a8648ce3d040302';
const hex = (u: Uint8Array) => Array.from(u, (x) => x.toString(16).padStart(2, '0')).join('');

function parseTime(b: Uint8Array, t: Tlv): Date {
  const s = new TextDecoder().decode(b.subarray(t.start + t.hdrLen, t.end));
  const full = t.tag === 0x17 ? (Number(s.slice(0, 2)) >= 50 ? '19' : '20') + s : s; // UTCTime vs GeneralizedTime
  return new Date(Date.UTC(+full.slice(0, 4), +full.slice(4, 6) - 1, +full.slice(6, 8), +full.slice(8, 10), +full.slice(10, 12), +full.slice(12, 14)));
}

export interface Cert { tbs: Uint8Array; sigOid: string; sig: Uint8Array; spki: Uint8Array; notBefore: Date; notAfter: Date }

export function parseCert(der: Uint8Array): Cert {
  const root = readTlv(der, 0);
  const [tbsT, algT, sigT] = children(der, root);
  const tbsC = children(der, tbsT);
  const i = tbsC[0].tag === 0xa0 ? 1 : 0; // optional version
  const validity = children(der, tbsC[i + 3]);
  const spkiT = tbsC[i + 5];
  const oidT = children(der, algT)[0];
  return {
    tbs: der.subarray(tbsT.start, tbsT.end),
    sigOid: hex(der.subarray(oidT.start + oidT.hdrLen, oidT.end)),
    sig: der.subarray(sigT.start + sigT.hdrLen + 1, sigT.end), // skip unused-bits byte
    spki: der.subarray(spkiT.start, spkiT.end),
    notBefore: parseTime(der, validity[0]), notAfter: parseTime(der, validity[1]),
  };
}

/** DER ECDSA signature -> raw r||s (WebCrypto format) */
function ecdsaDerToRaw(sig: Uint8Array, n: number): Uint8Array {
  const seq = readTlv(sig, 0);
  const [r, s] = children(sig, seq);
  const out = new Uint8Array(2 * n);
  const put = (t: Tlv, off: number) => { let v = sig.subarray(t.start + t.hdrLen, t.end); while (v.length > n && v[0] === 0) v = v.subarray(1); out.set(v, off + n - v.length); };
  put(r, 0); put(s, n);
  return out;
}

/** Verifies that `cert` was signed by the key in `issuerSpki` and is valid at `at`. */
export async function verifyCertSignature(cert: Cert, issuerSpki: Uint8Array, at: Date): Promise<boolean> {
  if (at < cert.notBefore || at > cert.notAfter) return false;
  const s = crypto.subtle;
  const buf = (u: Uint8Array) => u.slice() as unknown as BufferSource;
  if (cert.sigOid === OID_SHA256_RSA || cert.sigOid === OID_SHA384_RSA) {
    const hash = cert.sigOid === OID_SHA256_RSA ? 'SHA-256' : 'SHA-384';
    const k = await s.importKey('spki', buf(issuerSpki), { name: 'RSASSA-PKCS1-v1_5', hash }, false, ['verify']);
    return s.verify('RSASSA-PKCS1-v1_5', k, buf(cert.sig), buf(cert.tbs));
  }
  if (cert.sigOid === OID_ECDSA_SHA384 || cert.sigOid === OID_ECDSA_SHA256) {
    const hash = cert.sigOid === OID_ECDSA_SHA384 ? 'SHA-384' : 'SHA-256';
    for (const [curve, n] of [['P-384', 48], ['P-256', 32]] as const) {
      try {
        const k = await s.importKey('spki', buf(issuerSpki), { name: 'ECDSA', namedCurve: curve }, false, ['verify']);
        return s.verify({ name: 'ECDSA', hash }, k, buf(ecdsaDerToRaw(cert.sig, n)), buf(cert.tbs));
      } catch { /* try next curve */ }
    }
    return false;
  }
  throw new Error('unsupported certificate signature algorithm ' + cert.sigOid);
}
