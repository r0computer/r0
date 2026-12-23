// Model policy shared by the gateway and the browser: r0 only offers open-weight models that run inside an
// attested TEE. Closed models reached through a provider proxy (their weights run outside any enclave r0 can verify)
// are refused by id, before any attestation is even fetched. The browser applies the same rule to /config, so a
// gateway that listed such a model would still not get it into the picker.

const CLOSED_PREFIXES = [
  'anthropic/', 'openai/', 'google/', 'gemini', 'x-ai/', 'xai/', 'cohere/', 'mistralai/mistral-large', 'mistralai/mistral-medium',
  'perplexity/', 'amazon/', 'microsoft/', 'inflection/', 'ai21/', 'reka/',
];
const CLOSED_NAMES = /(^|\/)(gpt-(?!oss)|o\d(-|$)|chatgpt|claude|gemini|grok|command-r|sonar)/i;

/** U-chutesgemma: Google publishes the Gemma weights, so a provider can run them in its own enclave (the "google/"
 *  prefix above is for Gemini reached through a proxy). Only the plain Gemma name; listing still needs the full check. */
const OPEN_GEMMA = /^google\/gemma-[a-z0-9][a-z0-9.\-]*$/;

/** True if the id names a closed or proxied model that must never be listed. */
export function isClosedModel(id: string): boolean {
  const s = id.trim().toLowerCase();
  if (!s) return true;
  if (OPEN_GEMMA.test(s) && !/gemini|claude|gpt|grok/.test(s)) return false;
  return CLOSED_PREFIXES.some((p) => s.startsWith(p)) || CLOSED_NAMES.test(s);
}

/** Variants with their safety training removed ("abliterated", "uncensored"): r0 does not offer them. */
const REMOVED_SAFETY = /abliterat|uncensored|heretic/i;

/** Why r0 never offers this id (closed, proxied or safety removed), or undefined if the id alone does not rule it out. */
export function refusedReason(id: string): string | undefined {
  if (isClosedModel(id)) return 'closed model reached through a proxy: its weights run outside any enclave r0 can check';
  if (REMOVED_SAFETY.test(id)) return 'variant with its safety training removed (abliterated): not offered';
  return undefined;
}

export function openModelsOnly<T extends { id: string }>(models: T[]): T[] {
  return models.filter((m) => !refusedReason(m.id));
}
