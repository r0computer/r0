// S1-terms: Shielded models come from other makers, and using one means following its maker's usage policy (a
// condition of the provider r0 uses for Shielded). Before the first Shielded message on this device the preview shows
// one line with the policy link and "Accept and send"; the model details show the link too. The choice stays on this
// device only (it says nothing about what was asked), and nothing about it is sent anywhere.

/** Makers with a published usage policy (checked 2026-12-23: each page's title names it as a usage or acceptable use
 *  policy, or the model licence that holds the use rules). */
const BY_FAMILY: Record<string, string> = {
  Anthropic: 'https://www.anthropic.com/legal/aup',
  OpenAI: 'https://openai.com/policies/usage-policies/',
  Google: 'https://policies.google.com/terms/generative-ai/use-policy',
  xAI: 'https://x.ai/legal/acceptable-use-policy',
  Mistral: 'https://legal.mistral.ai/terms/usage-policy',
  Cohere: 'https://docs.cohere.com/docs/usage-policy',
  Amazon: 'https://aws.amazon.com/ai/responsible-ai/policy/',
  NVIDIA: 'https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/',
  'Liquid AI': 'https://www.liquid.ai/lfm-license',
};

/** Where the rules for this Shielded model are: the maker's policy, Llama's per-version policy, or else the model's
 *  public page, which names its maker and licence. `id` is r0's id ("shielded/<maker>/<model>"). */
export function policyFor(m: { id: string; family?: string }): { url: string; label: string } {
  const upstream = m.id.replace(/^shielded\//, '');
  const llama = /^meta-llama\/llama-(\d+)(?:\.(\d+))?/.exec(upstream);
  if (llama) {
    const v = llama[1] === '4' || !llama[2] ? `llama${llama[1]}` : `llama${llama[1]}_${llama[2]}`;
    return { url: `https://www.llama.com/${v}/use-policy/`, label: `Meta's Llama ${llama[1]}${llama[1] !== '4' && llama[2] ? '.' + llama[2] : ''} use policy` };
  }
  const url = m.family ? BY_FAMILY[m.family] : undefined;
  if (url) return { url, label: `${m.family}'s usage policy` };
  return { url: `https://openrouter.ai/${upstream.split('/').map(encodeURIComponent).join('/')}`, label: "the model's page (maker and licence)" };
}

const KEY = 'r0-shield-policy-ok';
/** Accepted on this device (once for all Shielded models: the line names the current model's policy). */
export function policyAccepted(): boolean { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } }
export function acceptPolicy(): void { try { localStorage.setItem(KEY, '1'); } catch { /* asked again next time */ } }
export function forgetPolicy(): void { try { localStorage.removeItem(KEY); } catch { /* nothing kept */ } }
