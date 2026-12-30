// Atom feed (RFC 4287) of r0's public key log (item 61): every key, app build and block-list entry, newest first,
// so anyone can follow the log in a feed reader. The feed is a convenience view: the signed head and the Merkle
// proofs (GET /keylog/*, checked by the app and `r0 keylog`) are what prove the log.
import type { KeyLogEntry, KeyLogHead } from '../../attest/src/tlog.ts';
import { esc } from './statusFeed.ts';

const KIND: Record<string, string> = {
  'ohttp-key': 'relay encryption key', 'credit-issuer-key': 'credit signing key', 'receipt-signer': 'receipt key',
  'receipt-pq-key': 'post-quantum receipt key', 'app-build': 'app build', 'ear-key': 'attestation result key',
  'engine-block': 'inference software block', 'engine-unblock': 'inference software unblock',
  'checkpoint-key': 'checkpoint key', 'shielded-ticket-key': 'Shielded invite ticket key', 'shielded-credit-key': 'Shielded credit key', 'shielded-trial-key': 'Shielded trial key', 'shielded-program-ticket-key': 'Shielded program ticket key', 'main2-credit-key': 'Base mainnet credit key', 'check-key': 'paid machine check key', 'notary-key': 'notary note key', download: 'download (SHA-256)', 'tls-cert': 'TLS certificate (SHA-256)', 'relay-compose': 'enclave relay build', 'forwarder-compose': 'Shielded forwarder build',
};

export function keyLogFeed(entries: KeyLogEntry[], head: KeyLogHead | undefined, o: { base: string; max?: number }): string {
  const max = o.max ?? 100;
  const items = entries.map((e, i) => ({ e, i })).slice(-max).reverse();
  const updated = items[0]?.e.at ?? head?.at ?? new Date(0).toISOString();
  const headLine = head ? ` Signed head: ${head.size} ${head.size === 1 ? 'entry' : 'entries'}, root ${head.root}, at ${head.at}.` : '';
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>tag:r0.computer,2026:keylog</id>
  <title>r0 public key log</title>
  <subtitle>${esc(`Every key r0 gives a device, every app build and every inference software block, in the order logged.${headLine} This feed is a view; the app and r0 keylog check the signed head and proofs.`)}</subtitle>
  <link rel="self" type="application/atom+xml" href="${esc(o.base)}/api/keylog/feed.xml"/>
  <link rel="alternate" type="text/html" href="${esc(o.base)}/#/integrity/keylog"/>
  <updated>${esc(updated)}</updated>
  <author><name>r0</name></author>
${items.map(({ e, i }) => `  <entry>
    <id>tag:r0.computer,2026:keylog/${i}</id>
    <title>${esc(`Entry ${i}: ${KIND[e.kind] ?? e.kind}`)}</title>
    <updated>${esc(e.at)}</updated>
    <summary>${esc(`Entry ${i} of r0's public key log: ${KIND[e.kind] ?? e.kind}, ${e.value}${e.note ? ` (${e.note})` : ''}, logged ${e.at}.`)}</summary>
  </entry>`).join('\n')}
</feed>
`;
}
