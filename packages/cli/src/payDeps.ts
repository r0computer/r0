// What a payment needs, as named imports. agent.ts and paidJobs.ts load this file with import() when they pay:
// import('viem') there would put the whole of viem, every chain and every word list into the browser file
// (bundlers cannot leave out the unused parts of a module loaded with import()); named imports here can.
export { x402Client } from '@x402/core/client';
// NIGHT-4r: the two x402 header helpers, here instead of from '@x402/core/http': that module also holds x402's server
// side, whose `import('@x402/paywall')` Next.js (Turbopack) cannot resolve, so a page importing the SDK did not build.
// Same encoding: base64 of the UTF-8 JSON; a header that is not base64 or not a JSON object is refused.
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const toB64 = (s: string) => { const b = new TextEncoder().encode(s); let bin = ''; for (const x of b) bin += String.fromCharCode(x); return btoa(bin); };
const fromB64 = (s: string) => new TextDecoder('utf-8').decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
export function encodePaymentSignatureHeader(payload: unknown): string { return toB64(JSON.stringify(payload)); }
export function decodePaymentRequiredHeader(header: string): any {
  if (!B64.test(header)) throw new Error('Invalid payment required header');
  const v = JSON.parse(fromB64(header));
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('Payment required header must decode to a JSON object');
  return v;
}
export { ExactEvmScheme } from '@x402/evm/exact/client';
export { privateKeyToAccount } from 'viem/accounts';
export { createPublicClient, http } from 'viem';
export { base, baseSepolia } from 'viem/chains';
