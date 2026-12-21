// P4e end-to-end check on a LOCAL ANVIL FORK of Base Sepolia (nothing is sent to the real network):
//   anvil --fork-url https://sepolia.base.org --port 18546 &   (127.0.0.1 only)
//   node scripts/bundle-node.mjs tools/p4e-fork.ts dist/tools/p4e-fork.mjs && node dist/tools/p4e-fork.mjs http://127.0.0.1:18546
// A software passkey (P-256, WebAuthn assertion format) owns a new smart account, exactly as the app makes one (P4d).
// The account gets test USDC on the fork (storage write), then pays twice through the gateway's own x402 route:
// first while it does not exist yet (ERC-6492: r0 deploys it from the allowed factory, then settles), then as a
// deployed account (ERC-1271). Prints one JSON line; exits 1 on any failure.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { createPublicClient, http, parseAbi, keccak256, encodeAbiParameters, toHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import { toWebAuthnAccount, toCoinbaseSmartAccount } from 'viem/account-abstraction';
import { p256 } from '@noble/curves/nist.js';
import { x402Client } from '@x402/core/client';
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import { createPayments } from '../packages/gateway/src/x402.ts';
import { smartFacilitator, SMART_FACTORY } from '../packages/gateway/src/x402Smart.ts';

const rpc = process.argv[2] ?? 'http://127.0.0.1:18546';
if (!/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(rpc)) { console.error('usage: p4e-fork.mjs http://127.0.0.1:PORT (a local anvil fork only)'); process.exit(2); }
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const env = Object.fromEntries(fs.readFileSync(path.join(os.homedir(), 'work/.secrets/testnet.env'), 'utf8').split('\n').map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/)).filter(Boolean).map((m) => [m![1], m![2]]));
const pk = env.TESTNET_PRIVATE_KEY as Hex;
const payTo = privateKeyToAccount(pk).address;
const pub = createPublicClient({ chain: baseSepolia, transport: http(rpc) });
const raw = (method: string, params: unknown[]) => pub.request({ method: method as any, params: params as any });
const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)']);
const usdc = (a: Hex) => pub.readContract({ address: USDC, abi: erc20, functionName: 'balanceOf', args: [a] }) as Promise<bigint>;
const fail = (msg: string, extra: object = {}) => { console.log(JSON.stringify({ ok: false, msg, ...extra })); process.exit(1); };

if ((await pub.getChainId()) !== 84532) fail('not a Base Sepolia fork');

// software passkey: P-256 key, WebAuthn assertion (authenticatorData || sha256(clientDataJSON), DER, low-S)
const sk = p256.utils.randomSecretKey();
const publicKey = toHex(p256.getPublicKey(sk, false).slice(1));
const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url');
let prompts = 0;
const getFn = async (opts: any) => {
  prompts++;
  const challenge = new Uint8Array(opts.publicKey.challenge);
  const clientDataJSON = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: b64u(challenge), origin: 'https://app.r0.computer', crossOrigin: false }));
  const authenticatorData = new Uint8Array([...createHash('sha256').update('app.r0.computer').digest(), 0x05, 0, 0, 0, 1]);
  const msg = new Uint8Array([...authenticatorData, ...createHash('sha256').update(clientDataJSON).digest()]);
  const signature = p256.sign(msg, sk, { format: 'der', lowS: true });
  return { id: 'p4e-test', type: 'public-key', response: { clientDataJSON: clientDataJSON.buffer, authenticatorData: authenticatorData.buffer, signature: signature.buffer } };
};
const owner = toWebAuthnAccount({ credential: { id: 'p4e-test', publicKey }, getFn, rpId: 'app.r0.computer' });
const sa = await toCoinbaseSmartAccount({ client: pub, owners: [owner], version: '1.1' });
const address = await sa.getAddress();
if (await pub.getCode({ address })) fail('fresh account already deployed?');

// test USDC on the fork: find the balance slot (FiatToken keeps balances in a mapping), write 5 USDC
let slot = -1;
for (let s = 0; s < 20 && slot < 0; s++) {
  const key = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [address, BigInt(s)]));
  await raw('anvil_setStorageAt', [USDC, key, toHex(5_000_000n, { size: 32 })]);
  if ((await usdc(address)) === 5_000_000n) slot = s; else await raw('anvil_setStorageAt', [USDC, key, toHex(0n, { size: 32 })]);
}
if (slot < 0) fail('could not give the account test USDC on the fork');
await raw('anvil_setBalance', [payTo, toHex(10n ** 17n)]);

const issuer = { issue: async (reqs: Uint8Array[]) => reqs.map(() => new Uint8Array([1])) } as any;
const downPublic = { verify: async () => { throw new Error('public facilitator must not be used'); }, settle: async () => { throw new Error('public facilitator must not be used'); }, getSupported: async () => { throw new Error('offline'); } } as any;
const payments = createPayments(issuer, { payTo, network: 'eip155:84532', facilitator: downPublic, smart: smartFacilitator(pk, rpc) });
const buy = payments.routes['POST /credits/buy'];
const body = new TextEncoder().encode(JSON.stringify({ requests: Array.from({ length: 100 }, () => b64u(randomBytes(8))) }));
const req = (headers: Record<string, string> = {}) => ({ method: 'POST', path: '/credits/buy', query: new URLSearchParams('pack=p100'), headers, body });
const signer = { address, signTypedData: (m: any) => sa.signTypedData(m), readContract: (a: any) => pub.readContract(a) };
const client = new x402Client().register('eip155:84532', new ExactEvmScheme(signer as any));

const results: object[] = [];
for (const round of ['first payment (account not deployed: ERC-6492)', 'second payment (deployed: ERC-1271)']) {
  const before = { user: await usdc(address), r0: await usdc(payTo) };
  const r1 = await buy(req());
  if (r1.status !== 402) fail(`${round}: expected 402, got ${r1.status}`);
  const payload = await client.createPaymentPayload(decodePaymentRequiredHeader(r1.headers!['payment-required']));
  const r2 = await buy(req({ 'payment-signature': encodePaymentSignatureHeader(payload) }));
  if (r2.status !== 200) fail(`${round}: payment refused`, { status: r2.status, body: r2.body });
  const after = { user: await usdc(address), r0: await usdc(payTo) };
  const deployed = !!(await pub.getCode({ address }));
  if (before.user - after.user !== 100_000n || after.r0 - before.r0 !== 100_000n || !deployed) fail(`${round}: balances or deployment wrong`, { before: String(before.user), after: String(after.user), deployed });
  results.push({ round, tx: (r2.body as any).tx, sigBytes: ((payload as any).payload.signature.length - 2) / 2 });
  // the same signed payment sent again must not pay (or give credits) twice
  const r3 = await buy(req({ 'payment-signature': encodePaymentSignatureHeader(payload) }));
  if (r3.status === 200 || (await usdc(address)) !== after.user) fail(`${round}: a replayed payment was accepted`, { status: r3.status });
}
console.log(JSON.stringify({ ok: true, account: address, factory: SMART_FACTORY, passkeyPrompts: prompts, replaysRefused: 2, results }));
