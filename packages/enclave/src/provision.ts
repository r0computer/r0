// S1-seal (PREPARED, NOT LIVE): the owner's one step after the forwarder boots. It fetches the forwarder's attestation
// with a fresh nonce, checks it (Intel signature, debug off, binding, published configuration and image), and only then
// seals the OpenRouter key and a new gateway token to the key born inside the enclave. The OpenRouter key is read from
// ~/work/.secrets/shielded.env and never printed; the gateway token is written to ~/work/.secrets/forwarder.env.
//
//   node dist/enclave/r0-provision.mjs <forwarder url> <published.json> [--simulated]
//   published.json: { "compose": ["<sha256>"], "mrTd": ["<hex>"] }
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes as nodeRandom } from 'node:crypto';
import { checkSealDoc, type SealDoc } from '../../attest/src/shieldSeal.ts';
import { sealRequest } from '../../attest/src/ehbp.ts';
import { KEM_XWING } from '../../attest/src/hpke.ts';
import { hexToBytes, bytesToHex, randomBytes } from '../../attest/src/bytes.ts';
import { pccsFetcher } from '../../attest/src/dcap.ts';

export async function provision(url: string, published: { compose: string[]; mrTd?: string[] }, openrouterKey: string, o: { simulated?: boolean; fetchImpl?: typeof fetch } = {}): Promise<{ gatewayToken: string }> {
  const f = o.fetchImpl ?? fetch;
  const nonce = bytesToHex(randomBytes(32));
  const doc = (await (await f(new URL(`/attestation?nonce=${nonce}`, url))).json()) as SealDoc;
  const chk = await checkSealDoc({ ...doc, provisioned: true }, nonce, { published, allowSimulated: o.simulated, fetchCollateral: o.simulated ? undefined : pccsFetcher() });
  if (!chk.ok) throw new Error(`forwarder not trusted: ${chk.problems.join('; ')}`);
  if (doc.provisioned) throw new Error('forwarder already has a key; restart it to provision again');
  const gatewayToken = 'gw-' + nodeRandom(32).toString('hex');
  const s = sealRequest(KEM_XWING, hexToBytes(doc.ehbpKey), new TextEncoder().encode(JSON.stringify({ openrouterKey, gatewayToken })));
  const r = await f(new URL('/provision', url), { method: 'POST', body: s.body as BodyInit, headers: { 'ehbp-encapsulated-key': s.encHex } });
  if (!r.ok) throw new Error(`provision refused: ${r.status}`);
  return { gatewayToken };
}

if (process.argv[1] && /r0-provision(\.m?js)?$|enclave[\\/]src[\\/]provision\.ts$/.test(process.argv[1])) {
  const [url, pub] = process.argv.slice(2);
  if (!url || !pub) { console.error('usage: r0-provision <forwarder url> <published.json> [--simulated]'); process.exit(2); }
  const secrets = path.join(os.homedir(), 'work/.secrets');
  const env = Object.fromEntries(fs.readFileSync(path.join(secrets, 'shielded.env'), 'utf8').split('\n').map((l) => l.split(/=(.*)/s, 2)).filter((x) => x.length === 2));
  const { gatewayToken } = await provision(url, JSON.parse(fs.readFileSync(pub, 'utf8')), env.OPENROUTER_API_KEY ?? '', { simulated: process.argv.includes('--simulated') });
  fs.writeFileSync(path.join(secrets, 'forwarder.env'), `R0_FORWARDER_URL=${url}\nR0_FORWARDER_TOKEN=${gatewayToken}\n`, { mode: 0o600 });
  console.log('forwarder provisioned; gateway token written to .secrets/forwarder.env');
}
