// What a device may sign when it buys credits. The price list, the token and r0's address are part of this code, so a
// changed answer from the server cannot make a wallet sign more, to someone else, or for longer.
export const PACK_PRICES: Record<string, { credits: number; units: string }> = { // units of test USDC (6 decimals)
  p100: { credits: 100, units: '100000' }, p500: { credits: 500, units: '500000' }, p1000: { credits: 1000, units: '1000000' },
};
export const PAY_NETWORK = 'eip155:84532';
export const PAY_ASSET = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
/** Where r0's own deployment is paid (test network). Other deployments (own gateway, tests) are not pinned. */
export const R0_PAY_TO = '0xd3a062b3753Cda79375A11cb62444FE7aC0890a3';
export const MAX_PAY_SECONDS = 600;
/** MAIN2 (switched off): real USDC on Base mainnet. r0's mainnet payee, given by the owner on 2026-12-25 (a cold
 *  wallet: no key for it is on r0's servers). A mainnet payment request from r0's own hosts must pay exactly this
 *  address, whatever the server says. r0 sells nothing on mainnet until the owner's MAIN2 GO; until then its mainnet
 *  routes do not exist (404) and nothing reaches this check. */
export const MAIN_NETWORK = 'eip155:8453';
export const MAIN_ASSET = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const R0_MAIN_PAY_TO = '0xCD5fe0B274E99241eE4b42BCD99d8B20B10054B5';

/** r0's own hosts: a payment request from any of them must pay r0's pinned address. */
export const R0_HOSTS = new Set(['app.r0.computer', 'api.r0.computer', 'r0.computer']);

/** Throws unless the payment request is exactly the one for this pack. `host`: whose API sent it. */
export function checkPaymentRequest(pr: any, packId: string, host: string, net: 'test' | 'main' = 'test'): void {
  const no = (why: string): never => { throw new Error(`the payment request does not fit the pack (${why}); nothing was signed`); };
  const pack = PACK_PRICES[packId], a = pr?.accepts?.[0];
  if (!pack) no(`unknown pack ${packId}`);
  if (!Array.isArray(pr?.accepts) || pr.accepts.length !== 1) no('not exactly one way to pay');
  const [network, asset, payTo] = net === 'main' ? [MAIN_NETWORK, MAIN_ASSET, R0_MAIN_PAY_TO] : [PAY_NETWORK, PAY_ASSET, R0_PAY_TO];
  if (a.scheme !== 'exact' || a.network !== network) no(net === 'main' ? 'not a payment on Base' : 'not a payment on Base Sepolia');
  if (String(a.asset).toLowerCase() !== asset.toLowerCase()) no('another token');
  if (String(a.amount) !== pack.units) no('another amount');
  if (!(Number.isInteger(a.maxTimeoutSeconds) && a.maxTimeoutSeconds > 0 && a.maxTimeoutSeconds <= MAX_PAY_SECONDS)) no('valid for too long');
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(a.payTo))) no('no valid address');
  // SEC-self: any spelling of r0's own hosts (case, a trailing dot, the API host) pins r0's address
  if (R0_HOSTS.has(host.toLowerCase().replace(/\.+$/, '')) && (!payTo || a.payTo.toLowerCase() !== payTo.toLowerCase())) no("not r0's address");
}

/** X402-live: what a device may sign for one paid job (units of USDC, test USDC on Base Sepolia; the same on Base for (b)). Same rules as a pack: one way to pay, Base
 *  Sepolia, test USDC, this exact amount, short validity, and r0's pinned address when r0's own host asks. */
export const JOB_PRICES: Record<'check' | 'notary' | 'report', string> = { check: '10000', notary: '10000', report: '50000' };

export function checkJobPaymentRequest(pr: any, job: string, host: string, net: 'test' | 'main' = 'test'): void {
  const no = (why: string): never => { throw new Error(`the payment request does not fit the ${job} (${why}); nothing was signed`); };
  const units = (JOB_PRICES as Record<string, string>)[job], a = pr?.accepts?.[0];
  if (!units) no(`unknown job ${job}`);
  if (!Array.isArray(pr?.accepts) || pr.accepts.length !== 1) no('not exactly one way to pay');
  const [network, asset, payTo] = net === 'main' ? [MAIN_NETWORK, MAIN_ASSET, R0_MAIN_PAY_TO] : [PAY_NETWORK, PAY_ASSET, R0_PAY_TO];
  if (a.scheme !== 'exact' || a.network !== network) no(net === 'main' ? 'not a payment on Base' : 'not a payment on Base Sepolia');
  if (String(a.asset).toLowerCase() !== asset.toLowerCase()) no('another token');
  if (String(a.amount) !== units) no('another amount');
  if (!(Number.isInteger(a.maxTimeoutSeconds) && a.maxTimeoutSeconds > 0 && a.maxTimeoutSeconds <= MAX_PAY_SECONDS)) no('valid for too long');
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(a.payTo))) no('no valid address');
  // MAIN2: while r0's mainnet payee is not pinned (empty), every mainnet request from r0's own hosts is refused here
  if (R0_HOSTS.has(host.toLowerCase().replace(/\.+$/, '')) && (!payTo || a.payTo.toLowerCase() !== payTo.toLowerCase())) no("not r0's address");
}
