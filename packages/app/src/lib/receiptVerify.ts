// Receipt verification in the browser (shared code in attest/src/receiptCheck.ts, also used by the r0 CLI).
import type { Receipt } from '../../../attest/src/receipt.ts';
import { verifyReceipt as check } from '../../../attest/src/receiptCheck.ts';
import { checkAnchor } from '../../../attest/src/anchorCheck.ts';
import { API, loadConfig } from './api.ts';
import { relayRpc } from './chainRelay.ts';

export { verifyReceiptLocal } from '../../../attest/src/receiptCheck.ts';
// W3: the onchain anchor is read through r0's relay, never straight from the browser to a node.
const read = relayRpc(() => loadConfig(), 'base-sepolia');
export const verifyReceipt = (r: Receipt) => check(r, { api: API, read });

/** X2 "Check on Base": only the anchor. r0 is asked for the public list of all batches, never for this receipt. */
export const checkOnBase = (r: Receipt) => checkAnchor(r, { rpc: read, list: async () => {
  const res = await fetch(API + '/receipts/batches', { credentials: 'omit' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
} });
