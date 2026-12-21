// Item 121: logs every TLS certificate r0's public address serves (kind tls-cert in the public key log), read from
// the outside like any client would, at start and every 10 minutes, so a renewal is logged within minutes. Only
// certificates that pass normal validation are logged. Configured with R0_TLS_HOST (off when unset).
import { probeCert, } from '../../attest/src/tlsProbe.node.ts';
import { certNote, type CertInfo } from '../../attest/src/tlsCert.ts';
import { log } from './log.ts';

export async function watchTlsOnce(host: string, add: (kind: 'tls-cert', value: string, note?: string) => boolean, probe: (h: string) => Promise<CertInfo> = probeCert): Promise<boolean> {
  try {
    const c = await probe(host);
    return add('tls-cert', c.certSha256, certNote(c));
  } catch {
    log({ event: 'tls_probe_failed' });
    return false;
  }
}

export function startTlsWatch(host: string | undefined, add: (kind: 'tls-cert', value: string, note?: string) => boolean, everyMs = 10 * 60_000) {
  if (!host) return;
  if (!/^[a-z0-9.-]{1,253}$/i.test(host)) { console.error('r0 gateway: R0_TLS_HOST is not a host name; TLS certificates are not logged'); return; }
  const go = () => { watchTlsOnce(host, add).catch(() => {}); };
  go();
  setInterval(go, everyMs).unref();
}
