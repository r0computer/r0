// X402-check routes: POST /check (one paid x402 call, no account) and GET /check (what it takes and costs).
import { json, type Handler } from './types.ts';
import { paidJobRoutes, mainInfo, TEST_NETWORK, type MainSale } from './x402Job.ts';
import { parseCheckInput, runMachineCheck, CheckNotRun, type CheckDeps, type CheckInput } from './machineCheck.ts';
import { MACHINE_CHECK_NOTE } from '../../attest/src/machineCheck.ts';
import { PRICES } from './x402Prices.ts';
import { JOB_LISTINGS } from './bazaar.ts';
import type { FacilitatorClient } from '@x402/core/server';
import type { Main2Guard } from './main2.ts';
import type { PaidLookup } from './x402Paid.ts';

export const CHECK_URL = 'https://app.r0.computer/api/check';
export const CHECK_DOCS = 'https://docs.r0.computer/agent-api.html#paid-machine-check-x402';

export function checkSaleRoutes(o: { deps: CheckDeps; publicKey: string; payTo: string; cap: Main2Guard; dir: string; demo?: boolean; facilitator?: FacilitatorClient; facilitatorUrl?: string; lookup?: PaidLookup; /** X402-live (b): also sold on Base mainnet (only while MAIN2 is open) */ main?: MainSale }): Record<string, Handler> {
  const known = (id: string) => o.deps.upstream.models().some((m) => m.id === id);
  const jobRoutes = paidJobRoutes<CheckInput>('/check', {
    listing: JOB_LISTINGS.check,
    name: 'check', price: PRICES.check.price, usd: PRICES.check.usd, payTo: o.payTo, facilitator: o.facilitator, facilitatorUrl: o.facilitatorUrl, lookup: o.lookup,
    url: CHECK_URL, description: 'One r0 machine check of an AI enclave (TEE): every check, the raw evidence and r0\'s signature (Base Sepolia test network)',
    parse: (b) => parseCheckInput(b, known, o.demo), cap: o.cap, dir: o.dir,
    run: async (input) => {
      try { return { ok: true, body: await runMachineCheck(input, o.deps) }; }
      catch (e) { if (e instanceof CheckNotRun) return { ok: false, status: e.status, error: e.message }; throw e; }
    },
  }, o.main);
  return {
    ...jobRoutes,
    'GET /check': async () => json(200, {
      what: 'One machine check of an AI enclave, paid with one x402 call (no account). Base Sepolia test network: test USDC only.',
      price: PRICES.check.price, network: TEST_NETWORK, testNetwork: true, payTo: o.payTo, asset: 'USDC', mainnet: mainInfo('/check', o.main),
      input: {
        model: 'a model id r0 lists (GET https://app.r0.computer/api/config); r0 fetches the report itself',
        nonce: 'optional, 64 hex characters you chose; the report must contain it (without it r0 picks a fresh random one)',
        report: 'optional: the provider\'s attestation report you fetched yourself with your nonce (then nonce is required)',
      },
      output: 'every check as passed, warning, not checked or failed, the time, the raw evidence and r0\'s Ed25519 signature',
      charged: 'only for a finished check (also one whose result is failed); a check that cannot run costs nothing; the same payment sent again returns the same result',
      signingKey: o.publicKey, keyLog: 'https://app.r0.computer/api/keylog/entries', note: MACHINE_CHECK_NOTE, docs: CHECK_DOCS,
      never: 'r0 never fetches a URL you send',
    }, { 'cache-control': 'public, max-age=300' }),
  };
}
