// Item 121 (Node only): reads the TLS certificate a host presents, after the normal certificate validation.
import tls from 'node:tls';
import { X509Certificate, createHash } from 'node:crypto';
import type { CertInfo } from './tlsCert.ts';

export function certInfo(der: Uint8Array, host: string): CertInfo {
  const x = new X509Certificate(der);
  const spki = x.publicKey.export({ type: 'spki', format: 'der' });
  return {
    host,
    certSha256: createHash('sha256').update(der).digest('hex'),
    spkiSha256: createHash('sha256').update(spki).digest('hex'),
    notAfter: new Date(x.validTo).toISOString(),
  };
}

/** Connects to host:port with SNI and ALPN http/1.1 (as an HTTPS request does), validates the certificate the
 *  usual way, and returns its hashes. Rejects on any TLS error or after `timeoutMs`. */
export function probeCert(host: string, port = 443, timeoutMs = 10_000): Promise<CertInfo> {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ host, port, servername: host, ALPNProtocols: ['http/1.1'], rejectUnauthorized: true }, () => {
      const c = s.getPeerCertificate(false);
      s.end();
      if (!c?.raw) { reject(new Error('no certificate')); return; }
      try { resolve(certInfo(new Uint8Array(c.raw), host)); } catch (e) { reject(e); }
    });
    s.setTimeout(timeoutMs, () => { s.destroy(); reject(new Error('timed out')); });
    s.on('error', (e) => { s.destroy(); reject(e); });
  });
}
