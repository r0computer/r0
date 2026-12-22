// U-identity-c: open models often guess their own name wrong (their training text names other models). A short line
// at the start of the request tells the model what it is, inside the encrypted request like the date line. It is a
// hint for the model's answer only: the proof of which model answers is the enclave check, not what the model says.
export interface IdentityOf { /** shown name, e.g. "DeepSeek V4.1 Flash" */ name: string; /** open weights id */ weights?: string; /** provider's display name */ provider?: string }

const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

export function identityLine(m: IdentityOf): string {
  const name = clean(m.name), w = m.weights ? clean(m.weights) : '', p = m.provider ? clean(m.provider) : '';
  return `Your model name is ${name}${w && w.toLowerCase() !== name.toLowerCase() ? ` (open weights ${w})` : ''}, an open model${p ? ` served by ${p}` : ''} on a remote server inside a hardware enclave, used through r0. You are not ChatGPT, and you cannot check your own hardware. If asked which model you are, say ${name} and do not guess another name.`;
}
export const IDENTITY_RE = /^Your model name is [^\n]{1,600}?\. You are not ChatGPT, and you cannot check your own hardware\. If asked which model you are, say [^\n]{1,130} and do not guess another name\.(?:\n\n)?/;
