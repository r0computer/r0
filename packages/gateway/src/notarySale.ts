// X402-notary routes: POST /notary (one paid x402 call: one 32-byte hash, nothing else), GET /notary/proof?hash=
// (free: where the hash is, with its Merkle proof and the transaction once the batch is on Base) and GET /notary.
// The hash enters the next receipt batch only after its payment is settled; the daily gas cap of the anchoring
// (spendGuard) applies as for every batch. No content, file, text or name is ever taken.
import { json, type Handler } from './types.ts';
import { paidJobRoutes, mainInfo, TEST_NETWORK, type MainSale } from './x402Job.ts';
import { makeNotaryNote, signNotaryNote, notaryHash, notaryLeaf, isHash32, NOTARY_LIMITS } from '../../attest/src/notary.ts';
import { PRICES } from './x402Prices.ts';
import { JOB_LISTINGS } from './bazaar.ts';
import type { FacilitatorClient } from '@x402/core/server';
import type { Main2Guard } from './main2.ts';
import type { PaidLookup } from './x402Paid.ts';
import type { ReceiptBook } from './receipts.ts';

export const NOTARY_URL = 'https://app.r0.computer/api/notary';
export const NOTARY_DOCS = 'https://docs.r0.computer/agent-api.html#paid-timestamp-notary-x402';

export function parseNotaryInput(body: Uint8Array): { hash: string } | string {
  if (body.length > 1000) return 'send only {"hash": "0x<64 hex>"}: r0 takes one 32-byte hash and nothing else';
  let x: any;
  try { x = JSON.parse(new TextDecoder().decode(body)); } catch { return 'send JSON: {"hash": "0x<64 hex>"}'; }
  if (!x || typeof x !== 'object' || Array.isArray(x)) return 'send a JSON object: {"hash": "0x<64 hex>"}';
  const extra = Object.keys(x).filter((k) => k !== 'hash');
  if (extra.length) return `unknown field: ${extra[0].slice(0, 40)} (r0 takes one 32-byte hash and nothing else: no file, text or name)`;
  if (!isHash32(x.hash)) return 'hash: 0x and 64 hex characters (a 32-byte hash, e.g. SHA-256 of your file, made on your side)';
  return { hash: x.hash.toLowerCase() };
}

export function notarySaleRoutes(o: { book: ReceiptBook; chain: () => { chainId: number; anchor?: string; network: string }; secret: () => string; publicKey: string; payTo: string; cap: Main2Guard; dir: string; facilitator?: FacilitatorClient; facilitatorUrl?: string; lookup?: PaidLookup; /** X402-live (b): also sold on Base mainnet (only while MAIN2 is open) */ main?: MainSale; now?: () => number }): Record<string, Handler> {
  const now = o.now ?? Date.now;
  const jobRoutes = paidJobRoutes<{ hash: string }>('/notary', {
    listing: JOB_LISTINGS.notary,
    name: 'notary', price: PRICES.notary.price, usd: PRICES.notary.usd, payTo: o.payTo, facilitator: o.facilitator, facilitatorUrl: o.facilitatorUrl, lookup: o.lookup,
    url: NOTARY_URL, description: 'A timestamp on Base for one 32-byte hash: a signed note at once, the Merkle proof and transaction after the next batch, usually within a minute (paid on the Base Sepolia test network)',
    parse: parseNotaryInput, cap: o.cap, dir: o.dir,
    run: async ({ hash }) => {
      const c = o.chain();
      const note = makeNotaryNote(hash, { receivedAt: new Date(now()), batchDue: new Date(o.book.nextAt()), proofBase: `${NOTARY_URL}/proof`, chainId: c.chainId, contract: c.anchor });
      return { ok: true, body: signNotaryNote(note, o.secret()) };
    },
    onPaid: (body: any) => { o.book.addNotary(body.note.leaf); },
  }, o.main);
  return {
    ...jobRoutes,
    'GET /notary/proof': async (r) => {
      const hash = (r.query.get('hash') ?? '').toLowerCase();
      if (!isHash32(hash)) return json(400, { error: 'hash: 0x and 64 hex characters' });
      const leaf = notaryLeaf(hash);
      const p = o.book.proof(leaf);
      const status = p.status === 'unknown' ? 'not received' : p.status;
      return json(200, { hash, notaryHash: notaryHash(hash), leaf, status, ...(p.status === 'anchored' || p.status === 'batched' ? { batch: p.batch, root: p.root, proof: p.proof, anchored: p.anchored } : {}),
        ...(p.status === 'pending' || p.status === 'batched' ? { nextBatch: new Date(o.book.nextAt()).toISOString() } : {}), limits: NOTARY_LIMITS,
        check: 'Repeat it without r0: recompute leaf = keccak256(keccak256(keccak256("r0 notary v1\\n" || hash))), follow the proof to the root, and read anchoredAt(root) from the contract on Base; or run r0 verify-notary <hash>.' },
        { 'cache-control': 'no-store' });
    },
    'GET /notary': async () => json(200, {
      what: 'A timestamp for one 32-byte hash of your work, paid with one x402 call (no account). Payment on the Base Sepolia test network (test USDC only); the timestamp goes into r0\'s next batch on Base, usually within a minute.',
      price: PRICES.notary.price, network: TEST_NETWORK, testNetwork: true, payTo: o.payTo, asset: 'USDC', mainnet: mainInfo('/notary', o.main),
      input: { hash: '0x and 64 hex characters, made on your side (for example SHA-256 of your file). Nothing else: no file, text or name.' },
      output: 'a note signed by r0 at once; after the next batch (usually within a minute), GET /api/notary/proof?hash= gives the Merkle proof and the transaction on Base',
      limits: NOTARY_LIMITS, signingKey: o.publicKey, keyLog: 'https://app.r0.computer/api/keylog/entries', anchoredOn: o.chain().network, docs: NOTARY_DOCS,
    }, { 'cache-control': 'public, max-age=300' }),
  };
}
