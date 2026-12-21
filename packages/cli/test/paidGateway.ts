// The real gateway code in this process, with the simulated enclave and a pretend payment service (counts, no money).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../gateway/src/app.ts';
import { MockUpstream } from '../../gateway/src/upstream/mock.ts';
import { CreditIssuer } from '../../gateway/src/credits.ts';
import { loadOrCreateGatewayKey, gatewayKeys } from '../../gateway/src/ohttpLayer.ts';
import { KeyLog } from '../../gateway/src/keyLog.ts';
import { setLogSink } from '../../gateway/src/log.ts';
import { ReceiptBook } from '../../gateway/src/receipts.ts';
import { createPayments } from '../../gateway/src/x402.ts';
import { randomBytes, bytesToHex } from '../../attest/src/bytes.ts';
import { decodePaymentRequiredHeader, encodePaymentRequiredHeader } from '@x402/core/http';
import { inProcessFetch } from '../../gateway/test/helpers.ts';

export const API = 'http://gw/api';
export const key = ('0x' + bytesToHex(randomBytes(32))) as `0x${string}`;
export async function paidGateway() {
  const fac = {
    calls: [] as any[],
    async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} } as any; },
    async verify(p: any) { this.calls.push(['verify', p]); return { isValid: true, payer: p?.payload?.authorization?.from } as any; },
    async settle() { this.calls.push(['settle']); return { success: true, transaction: '0xtx', network: 'eip155:84532' } as any; },
  };
  const payHeaders: string[] = [];
  /** Changes the payment request (402) a gateway answers with, as a changed server would. */
  const hooks: { ask?: (pr: any) => void } = {};
  setLogSink(() => {});
  const book = new ReceiptBook(fs.mkdtempSync(path.join(os.tmpdir(), 'r0agent-book-')), ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32)));
  const issuer = await CreditIssuer.create();
  const gk = await loadOrCreateGatewayKey();
  const keylog = new KeyLog(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0agent-kl-')), 'keylog.json'), { address: book.signer, sign: (m) => book.signText(m) });
  for (const k of gatewayKeys(gk)) keylog.add('ohttp-key', bytesToHex(k.config));
  keylog.add('credit-issuer-key', issuer.publicKeyB64);
  keylog.add('receipt-signer', book.signer);
  keylog.add('receipt-pq-key', book.pqKeyId);
  const pay = createPayments(issuer, { payTo: '0x' + '11'.repeat(20), network: 'eip155:84532', facilitator: fac as any });
  const app = createApp({ upstream: await MockUpstream.create(0), issuer, gatewayKey: gk, freeCreditsPerDay: 50, relayLimitPerMin: 1000, maxBody: 1_500_000,
    extraRoutes: { ...book.routes(), ...keylog.routes(), ...pay.routes,
      // U-buyrelay: purchases reach the gateway sealed, so they are recorded and changed here and not on the way.
      'POST /credits/buy': async (r: any) => {
        if (r.via !== 'ohttp' || r.ip) throw new Error('a purchase must come through the relay');
        const h = r.headers['payment-signature']; if (h) payHeaders.push(h);
        const a = await pay.routes['POST /credits/buy'](r) as any;
        if (a.status !== 402 || !hooks.ask) return a;
        const pr: any = decodePaymentRequiredHeader(a.headers['payment-required']); hooks.ask(pr);
        return { ...a, headers: { ...a.headers, 'payment-required': encodePaymentRequiredHeader(pr) } };
      } }, publicConfig: () => ({ receiptSigner: book.signer, receiptPqKeyId: book.pqKeyId }) } as any);
  const f = inProcessFetch(app.handle, 'agent-machine');
  return { f, fac, payHeaders, hooks };
}
