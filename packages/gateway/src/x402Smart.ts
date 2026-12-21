// P4e: paying from a passkey account (a smart account owned by a P-256 passkey, P4d). Such an account signs the
// EIP-3009 transfer with an ERC-1271 signature; before its first payment the account does not exist onchain yet, so the
// signature comes wrapped as ERC-6492 (factory + deploy data + inner signature). r0 settles these payments itself on
// Base Sepolia with its testnet key: deploy the account through the one allowed factory, then call the USDC
// transferWithAuthorization with the inner signature. No bundler, no paymaster, no account anywhere, and the user
// needs no ETH. Plain wallet signatures (65 bytes) keep going to the public facilitator as before.
import { x402Facilitator } from '@x402/core/facilitator';
import type { FacilitatorClient } from '@x402/core/server';
import { registerExactEvmScheme } from '@x402/evm/exact/facilitator';
import { toFacilitatorEvmSigner } from '@x402/evm';
import { createWalletClient, http, publicActions, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import { sendInTurn } from './sendQueue.ts';

/** The smart-account factory (v1.1) the app uses (packages/app/src/lib/wallet.ts SMART_FACTORY). The only factory r0
 *  deploys from. */
export const SMART_FACTORY = '0xba5ed110efdba3d005bfc882d75358acbbb85842';
export const BASE_SEPOLIA = 'eip155:84532';

/** True when the payment's signature is not a plain 65-byte wallet signature: a smart account's ERC-1271 signature,
 *  ERC-6492 wrapped or not. */
export function isSmartPayment(payload: unknown): boolean {
  const sig = (payload as any)?.payload?.signature;
  return typeof sig === 'string' && /^0x[0-9a-fA-F]*$/.test(sig) && sig.length > 2 + 65 * 2;
}

/** r0's own facilitator for Base Sepolia, signing with the testnet key. Only smart-account payments reach it. */
export function smartFacilitator(privateKey: Hex, rpc = process.env.R0_BASE_RPC ?? 'https://sepolia.base.org'): FacilitatorClient {
  const account = privateKeyToAccount(privateKey);
  const client = createWalletClient({ account, chain: baseSepolia, transport: http(rpc) }).extend(publicActions);
  const mined = (hash: Hex) => client.waitForTransactionReceipt({ hash, timeout: 30_000 });
  const signer = toFacilitatorEvmSigner({
    address: account.address,
    readContract: (a: any) => client.readContract(a),
    verifyTypedData: (a: any) => client.verifyTypedData(a),
    writeContract: (a: any) => sendInTurn(() => client.writeContract({ ...a, account, chain: baseSepolia }), mined),
    sendTransaction: (a: any) => sendInTurn(() => client.sendTransaction({ ...a, account, chain: baseSepolia }), mined),
    waitForTransactionReceipt: (a: any) => client.waitForTransactionReceipt(a),
    getCode: (a: any) => client.getCode(a),
  } as any);
  const fac = new x402Facilitator();
  registerExactEvmScheme(fac, { signer, networks: [BASE_SEPOLIA] as any, eip6492AllowedFactories: [SMART_FACTORY] });
  return {
    verify: (p, r) => fac.verify(p, r),
    settle: (p, r) => fac.settle(p, r),
    getSupported: async () => fac.getSupported() as any,
  };
}

/** Sends smart-account payments to r0's own facilitator and every other payment to the public one. The list of
 *  supported kinds comes from the public facilitator, or from r0's when the public one is unreachable. */
export function routeSmartPayments(pub: FacilitatorClient, smart: FacilitatorClient): FacilitatorClient {
  return {
    verify: (p, r) => (isSmartPayment(p) ? smart : pub).verify(p, r),
    settle: (p, r) => (isSmartPayment(p) ? smart : pub).settle(p, r),
    getSupported: () => pub.getSupported().catch(() => smart.getSupported()),
  };
}
