// Asks the live gateway for the price of a pack through the relay, as the app does (U-buyrelay). Pays nothing, signs
// nothing. usage: node scripts/bundle-node.mjs tools/buy-check.ts dist/tools/buy-check.mjs && node dist/tools/buy-check.mjs [api url]
import { buyCall } from '../packages/attest/src/buyCall.ts';
import { checkPaymentRequest } from '../packages/attest/src/payCheck.ts';
import { prepareToken } from '../packages/attest/src/credits.ts';
import { b64url, b64urlDecode } from '../packages/attest/src/bytes.ts';
import { decodePaymentRequiredHeader } from '@x402/core/http';
const api = process.argv[2] ?? 'https://app.r0.computer/api';
const c: any = await (await fetch(api + '/config')).json();
const reqs = await Promise.all(Array.from({ length: 100 }, () => prepareToken(b64urlDecode(c.issuerKey))));
const r = await buyCall({ relayUrl: api + '/relay', gatewayKeyConfig: c.gatewayKeyConfig, gatewayKeyConfigs: c.gatewayKeyConfigs, gatewayKeysExt: c.gatewayKeysExt, requireLifetimes: true }, 'p100', JSON.stringify({ requests: reqs.map((t) => b64url(t.request)) }));
if (r.status !== 402) throw new Error('expected 402, got ' + r.status);
const pr = decodePaymentRequiredHeader(r.paymentRequired!);
checkPaymentRequest(pr, 'p100', new URL(api).hostname);
console.log('ok: 402 through the relay, payment request passes the device check', pr.accepts[0].amount, pr.accepts[0].network);
