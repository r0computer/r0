// U-identity-c: open models often guess their own name wrong (their training text names other models). A short line
// at the start of the request tells the model what it is, inside the encrypted request like the date line. It is a
// hint for the model's answer only: the proof of which model answers is the enclave check, not what the model says.
export interface IdentityOf { /** shown name, e.g. "DeepSeek V4.1 Flash" */ name: string; /** open weights id */ weights?: string; /** provider's display name */ provider?: string }

const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

export function identityLine(m: IdentityOf): string {
  const name = clean(m.name), w = m.weights ? clean(m.weights) : '', p = m.provider ? clean(m.provider) : '';
  return `You are ${name}${w && w.toLowerCase() !== name.toLowerCase() ? ` (open weights ${w})` : ''}${p ? `, served by ${p}` : ''} through r0. If asked which model you are, give this name and do not guess another.`;
}
export const IDENTITY_RE = /^You are [^\n]{1,400}? through r0\. If asked which model you are, give this name and do not guess another\.(?:\n\n)?/;
