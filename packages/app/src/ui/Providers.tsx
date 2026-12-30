// Providers panel: which confidential-inference providers r0 uses, whether each answers yet, and a live attestation
// check of each one run in this browser (also for a provider that has no r0 key yet: its attestation is public).
import { useEffect, useState } from 'preact/hooks';
import { cachedConfig, loadConfig, type Config, type ProviderInfo } from '../lib/api.ts';
import { verifyProvider, type Verified } from '../lib/verify.ts';
import { Checks } from './Badge.tsx';
import { hwBadge } from './ModelPicker.tsx';

const STATUS: Record<ProviderInfo['status'], string> = {
  live: 'Answering',
  demo: 'Demo (simulated)',
  'attest-only': 'Attestation checkable now; answers soon',
};

const ABOUT: Record<string, string> = {
  'near-ai': 'Models run in Intel TDX or AMD SEV-SNP confidential VMs with NVIDIA GPUs in confidential-computing mode. Messages are encrypted to a key inside the model enclave.',
  chutes: 'Each model instance runs in its own Intel TDX confidential VM with NVIDIA GPUs in confidential-computing mode, on machines run by independent operators. Your device encrypts with post-quantum ML-KEM-768 straight to the instance it checked.',
  tinfoil: 'Requests go to an inference router in an AMD SEV-SNP or Intel TDX confidential VM whose code release is signed and logged publicly. Bodies are encrypted with hybrid post-quantum encryption (X25519 + ML-KEM-768) to a key that VM attests; it forwards to the model enclaves behind it.',
};

export function Providers({ bare }: { /** in a sheet titled Providers: no own heading */ bare?: boolean } = {}) {
  const [cfg, setCfg] = useState<Config | undefined>(cachedConfig());
  const [res, setRes] = useState<Record<string, Verified | 'busy' | undefined>>({});
  useEffect(() => { loadConfig().then(setCfg).catch(() => {}); }, []);
  const list = cfg?.providers ?? [];
  if (!cfg || !list.length) return null;
  const check = async (id: string) => {
    setRes((r) => ({ ...r, [id]: 'busy' }));
    const v = await verifyProvider(cfg, id);
    setRes((r) => ({ ...r, [id]: v }));
  };
  return (
    <section class="providers" aria-labelledby={bare ? undefined : "prov-h"}>
      {!bare && <h2 id="prov-h">Providers</h2>}
      <p class="small muted">If a provider cannot answer, r0 tries the same open model at another provider, after checking that provider's enclave too. The answer says which provider gave it.</p>
      <ul class="plist">
        {list.map((p) => {
          const r = res[p.id];
          const v = r && r !== 'busy' ? r : undefined;
          const b = v ? hwBadge(v) : undefined;
          return (
            <li key={p.id} class="pcard">
              <div class="prow">
                <b>{p.name}</b>
                <span class={`pill ${p.status === 'live' ? 'ok' : p.status === 'demo' ? 'demo' : 'idle'}`}>{STATUS[p.status]}{p.models ? ` · ${p.models} model${p.models === 1 ? '' : 's'}` : ''}</span>
              </div>
              {ABOUT[p.id] && <p class="small">{ABOUT[p.id]}</p>}
              <div class="prow">
                <button class="btn small" onClick={() => check(p.id)} disabled={r === 'busy'} aria-label={`${r === 'busy' ? 'Checking…' : v ? 'Check again' : 'Check attestation now'}: ${p.name}`}>{r === 'busy' ? 'Checking…' : v ? 'Check again' : 'Check attestation now'}</button>
                {b && <span class={`hw ${b.cls}`} role="status">{b.text}</span>}
              </div>
              {v && <>
                <p class="small">{v.summary}</p>
                <Checks checks={v.checks} />
                {v.identity?.measurement && <p class="small mono muted wrap">measurement {v.identity.measurement}</p>}
              </>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
