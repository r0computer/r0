// Receipt verification in the browser (shared code in attest/src/receiptCheck.ts, also used by the r0 CLI).
import type { Receipt } from '../../../attest/src/receipt.ts';
import { verifyReceipt as check } from '../../../attest/src/receiptCheck.ts';
import { checkAnchor, BASE_MAINNET } from '../../../attest/src/anchorCheck.ts';
import { API, loadConfig } from './api.ts';
import { relayRpc } from './chainRelay.ts';

export { verifyReceiptLocal } from '../../../attest/src/receiptCheck.ts';
// W3: the onchain anchor is read through r0's relay, never straight from the browser to a node.
// MAIN1: receipts are anchored on Base mainnet since 2026-12-21; older ones on Base Sepolia.
const sepolia = relayRpc(() => loadConfig(), 'base-sepolia'), mainnet = relayRpc(() => loadConfig(), 'base');
const read = (method: string, params: unknown[], chainId: number) => (chainId === BASE_MAINNET ? mainnet : sepolia)(method, params);
export const verifyReceipt = (r: Receipt) => check(r, { api: API, read });

/** One of r0's public lists of all batches (the same for everyone). */
export async function batchList(id: number): Promise<unknown> {
  const res = await fetch(`${API}/receipts/batches?chain=${id}`, { credentials: 'omit', cache: 'no-cache' }); // ANCHOR-1min: never an old copy
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** X2 "Check on Base": only the anchor. r0 is asked for the public lists of all batches, never for this receipt. */
export const checkOnBase = (r: Receipt) => checkAnchor(r, { rpc: read, list: batchList });

/** REVIEW-B: the sheet's line without a tap, from the lists only (no request names the receipt or its batch). */
export const receiptListState = async (r: Receipt) => (await import('./receiptBase.ts')).listState(r, batchList);
