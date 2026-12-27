// BOX-page test fixture: a receipt as the box agent gets it, signed by a made-up r0 key and enclave key.
import { ed25519 } from '@noble/curves/ed25519.js';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { contentHash, receiptHash, type Receipt, type ReceiptCore } from '../../attest/src/receipt.ts';
import { bytesToHex, enc } from '../../attest/src/bytes.ts';
import { BOX_MOMENTS, BOX_SYSTEM, boxQuestion } from '../../cli/src/boxMoments.ts';

export const r0 = privateKeyToAccount(generatePrivateKey());

export async function makeBoxReceipt(answer = 'DECISION: SELL 10% OF THE ETH\nWHY: ETH is below 3,200 and volume rose.', moment = 0): Promise<Receipt> {
  const salt = new Uint8Array(32).fill(7), messages = [{ role: 'system', content: BOX_SYSTEM }, { role: 'user', content: boxQuestion(BOX_MOMENTS[moment]) }];
  const ek = ed25519.utils.randomSecretKey(), pub = bytesToHex(ed25519.getPublicKey(ek));
  const core: ReceiptCore = { v: 1, kind: 'r0-answer-receipt', provider: 'near', model: 'Qwen/Qwen3.6-35B-A3B-FP8', measurement: 'm', quoteHash: 'a'.repeat(64), e2eeKey: pub,
    verifiedAt: '2026-12-27T22:00:00Z', answeredAt: '2026-12-27T22:00:05Z', chatId: 'c1', contentHash: contentHash(salt, messages, answer), requestHash: 'b'.repeat(64), responseHash: 'c'.repeat(64), demo: false };
  const text = `${core.model}:${core.requestHash}:${core.responseHash}`;
  core.enclaveSig = { text, signature: bytesToHex(ed25519.sign(enc.encode(text), ek)), signing_key: pub, algo: 'ed25519' };
  const rh = receiptHash(core);
  return { core, receiptHash: rh, r0: { signer: r0.address, signature: await r0.signMessage({ message: { raw: rh as `0x${string}` } }) }, format: 2, salt: bytesToHex(salt), content: { messages, answer } };
}

