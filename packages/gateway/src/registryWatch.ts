// Periodically verifies each live model's attestation offchain (the shared full check, AMD hosts included) and anchors new
// measurements in the onchain registry. Also serves the list of anchored measurements to browsers.
import type { Hex } from 'viem';
import { newNonce } from '../../attest/src/near.ts';
import type { Upstream } from './upstream/types.ts';
import type { Chain } from './chain.ts';
import { json, type Handler } from './types.ts';
import { log } from './log.ts';
import { fullCheck, type ReportVerifier } from './fullCheck.ts';
import fs from 'node:fs';

export interface RegistryEntry { model: string; provider: string; measurement: string; quoteHash: string; verifiedAt: string; state: string; network?: string; txHash?: string; recordId?: number; explorer?: string;
  /** Records of the same enclave on chains used before (Base Sepolia before MAIN1). */ earlier?: { network: string; txHash: string; recordId?: number; explorer?: string }[] }
const RANK: Record<string, number> = { none: 0, 'anvil-fork': 1, 'base-sepolia': 2, base: 3 };

export class RegistryWatch {
  entries: RegistryEntry[] = [];
  constructor(private upstream: Upstream, private chain: () => Chain, private file: string, private verify: ReportVerifier = fullCheck()) {
    if (fs.existsSync(file)) this.entries = JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  /** Replaced in one step: half a file would stop the gateway from starting. */
  private save() { const tmp = this.file + '.new'; fs.writeFileSync(tmp, JSON.stringify(this.entries), { mode: 0o600 }); fs.renameSync(tmp, this.file); }

  async runOnce(): Promise<void> {
    if (this.upstream.mode !== 'live') return;
    const c = this.chain();
    for (const m of this.upstream.models()) {
      if (m.provider !== 'near-ai') continue; // anchoring covers the TDX + GPU measurements of the first provider for now
      try {
        const nonce = newNonce();
        const rep = await this.upstream.report(m.id, nonce);
        const v = await this.verify(rep.body, nonce, m.id);
        if (v.state !== 'verified' || !v.identity) { log({ event: 'registry_skip', model: m.id, reason: v.state }); continue; }
        const id = v.identity;
        let e = this.entries.find((x) => x.measurement === id.measurement && x.model === m.id);
        if (!e) { e = { model: m.id, provider: id.provider, measurement: id.measurement, quoteHash: id.quoteHash!, verifiedAt: v.verifiedAt, state: 'verified-offchain' }; this.entries.push(e); }
        e.verifiedAt = v.verifiedAt;
        // A record moves forward only: fork -> Base Sepolia -> Base mainnet (MAIN1 re-records each verified enclave once).
        if (c.writable && RANK[c.info.network] > RANK[e.network ?? 'none']) {
          if (e.network && e.txHash && RANK[e.network] >= RANK['base-sepolia']) e.earlier = [...(e.earlier ?? []), { network: e.network, txHash: e.txHash, recordId: e.recordId, explorer: e.explorer }];
          const tx = await c.recordAttestation({ measurement: ('0x' + id.measurement) as Hex, quoteHash: ('0x' + id.quoteHash) as Hex, composeHash: ('0x' + (id.composeHash || '00'.repeat(32))) as Hex, mrtd: ('0x' + id.mrTd) as Hex, provider: id.provider, model: m.id, verifiedAt: Math.floor(Date.now() / 1000) });
          const rec = await c.lookup(('0x' + id.measurement) as Hex);
          Object.assign(e, { network: c.info.network, txHash: tx, recordId: rec?.id, explorer: c.info.explorer ? `${c.info.explorer}/tx/${tx}` : undefined, state: 'anchored' });
        }
        this.save();
      } catch (err: any) { log({ event: 'registry_error', model: m.id, reason: String(err?.shortMessage ?? err?.message ?? err).slice(0, 80) }); }
    }
  }

  routes(): Record<string, Handler> {
    return { 'GET /registry': async () => json(200, { chain: this.chain().info, entries: this.entries }, { 'cache-control': 'max-age=60' }) };
  }
}
