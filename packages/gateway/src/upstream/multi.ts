// Several providers behind one gateway. Each model id belongs to exactly one provider; requests are routed by id.
// Failover between providers happens in the browser (it must re-check the other enclave's attestation and encrypt
// to that enclave's key, which r0 cannot do for it); the gateway only says which models share the same weights.
import { openModelsOnly } from '../../../attest/src/modelPolicy.ts';
import type { Upstream, ModelInfo, ProviderInfo, AudioModelInfo, ImageModelInfo } from './types.ts';

export interface ProviderEntry {
  id: string; name: string;
  up: Upstream;
  /** Public attestation for this provider even when it offers no models (no key yet). */
  publicReport?: (nonce: string) => Promise<{ status: number; body: Uint8Array; contentType: string }>;
}

const SIM_NAMES: Record<string, string> = { 'r0-demo': 'Demo provider', 'r0-demo-b': 'Demo provider B' };
const notFound = () => ({ status: 404, contentType: 'application/json', body: new TextEncoder().encode('{"error":"unknown model"}') });

export class MultiUpstream implements Upstream {
  constructor(private entries: ProviderEntry[]) {}

  /** The provider serving a model; providers hidden in live mode (simulated ones) own nothing. */
  private owner(model: string): Upstream | undefined {
    const live = this.mode === 'live';
    for (const e of this.entries) if ((!live || e.up.mode === 'live') && e.up.models().some((m) => m.id === model)) return e.up;
    return undefined;
  }
  /** The first provider that is answering for real decides the headline mode/name; otherwise the first one. */
  private lead(): Upstream {
    return this.entries.find((e) => e.up.mode === 'live' && e.up.models().length)?.up ?? this.entries[0].up;
  }
  get name() { return this.lead().name; }
  get mode() { return this.entries.some((e) => e.up.mode === 'live' && e.up.models().length) ? 'live' as const : 'demo' as const; }

  models(): ModelInfo[] {
    const seen = new Set<string>();
    const out: ModelInfo[] = [];
    // In live mode simulated providers are never mixed in.
    const live = this.mode === 'live';
    for (const e of this.entries) {
      if (live && e.up.mode !== 'live') continue;
      for (const m of openModelsOnly(e.up.models())) if (!seen.has(m.id)) { seen.add(m.id); out.push(m); }
    }
    return out;
  }

  providers(): ProviderInfo[] {
    const live = this.mode === 'live';
    const out: ProviderInfo[] = [];
    for (const e of this.entries) {
      const n = e.up.models().length;
      // A provider still in demo mode is the simulated one: listed under its own name, never as the real provider.
      const sim = e.up.mode !== 'live' && e.up.name !== e.id;
      if (n && (!live || e.up.mode === 'live')) out.push({ id: sim ? e.up.name : e.id, name: sim ? (SIM_NAMES[e.up.name] ?? 'Demo provider') : e.name, status: e.up.mode === 'live' ? 'live' : 'demo', models: n });
      else if (e.publicReport) out.push({ id: e.id, name: e.name, status: 'attest-only', models: 0 });
    }
    return out;
  }

  async providerReport(provider: string, nonce: string) {
    const e = this.entries.find((x) => x.id === provider || x.up.name === provider);
    if (!e) return undefined;
    if (e.publicReport) return e.publicReport(nonce);
    const m = e.up.models()[0];
    return m ? e.up.report(m.id, nonce) : undefined;
  }

  audioModels(): AudioModelInfo[] {
    const live = this.mode === 'live';
    return this.entries.filter((e) => !live || e.up.mode === 'live').flatMap((e) => e.up.audioModels?.() ?? []);
  }
  private audioOwner(model: string): Upstream | undefined {
    const live = this.mode === 'live';
    return this.entries.find((e) => (!live || e.up.mode === 'live') && (e.up.audioModels?.() ?? []).some((m) => m.id === model))?.up;
  }
  audio(model: string, h: Record<string, string>, body: Uint8Array) { const u = this.audioOwner(model); return u?.audio ? u.audio(model, h, body) : Promise.resolve(notFound()); }
  imageModels(): ImageModelInfo[] {
    const live = this.mode === 'live';
    return this.entries.filter((e) => !live || e.up.mode === 'live').flatMap((e) => e.up.imageModels?.() ?? []);
  }
  private imageOwner(model: string): Upstream | undefined {
    const live = this.mode === 'live';
    return this.entries.find((e) => (!live || e.up.mode === 'live') && (e.up.imageModels?.() ?? []).some((m) => m.id === model))?.up;
  }
  image(model: string, h: Record<string, string>, body: Uint8Array) { const u = this.imageOwner(model); return u?.image ? u.image(model, h, body) : Promise.resolve(notFound()); }
  report(model: string, nonce: string, o?: { batch?: boolean }) { const u = this.owner(model) ?? this.audioOwner(model) ?? this.imageOwner(model); return u ? u.report(model, nonce, o) : Promise.resolve(notFound()); }
  chat(model: string, h: Record<string, string>, body: Uint8Array) {
    const u = this.owner(model);
    if (!u) return Promise.resolve({ status: 404, contentType: 'application/json', stream: (async function* () { yield new TextEncoder().encode('{"error":"unknown model"}'); })() });
    return u.chat(model, h, body);
  }
  signature(chatId: string, model: string) {
    const u = this.owner(model);
    if (!u?.signature) return Promise.resolve(notFound());
    return u.signature(chatId, model);
  }
}
