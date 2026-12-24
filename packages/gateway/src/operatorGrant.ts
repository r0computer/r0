// Operator test grant (P1e): credits for the operator's own live smoke tests, minted on the server itself.
// There is no network route for this at all: a local tool reads the credit issuer's key from ~/work/.secrets and
// blind-signs tokens in-process, so nothing can be asked for through nginx, the relay or the gateway port. The public
// free tier is not touched (its per-IP counter lives in the gateway process and is unchanged).
// Two hard stops per UTC day, counted in a small file in the data directory (owner decision l, 2026-12-22; numbers from decision l2, 2026-12-23):
// OPERATOR_DAILY_LIMIT live requests, and OPERATOR_DAILY_USD estimated spend over all providers. The estimate is the
// credits minted (each credit is CREDIT_USD; r0 prices a model's credits from the provider's token prices, rounded up),
// so tokens minted but not used still count: the estimate can only be too high, never too low.
import fs from 'node:fs';
import path from 'node:path';
import { CreditIssuer, tokenId } from './credits.ts';
import { OPERATOR_TOKENS_FILE, recordOperatorTokens } from './ownTests.ts';
import { prepareToken } from '../../attest/src/credits.ts';

export const OPERATOR_DAILY_LIMIT = 1000;
export const OPERATOR_DAILY_USD = 5;
export const CREDIT_USD = 0.001;
/** Operator requests may ask for at most this many answer tokens (owner decision l). */
export const OPERATOR_MAX_TOKENS = 1000;
/** Spend counted per request in a counter file written before the USD stop: 20 credits, several times a short request. */
export const LEGACY_REQUEST_USD = 0.02;

export interface GrantState { day: string; requests: number; usd: number }

const today = (now: number) => new Date(now).toISOString().slice(0, 10);

/** Reads the counter; a missing, unreadable or old file counts as zero for today. */
export function readGrant(file: string, now = Date.now()): GrantState {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j && j.day === today(now) && Number.isInteger(j.requests) && j.requests >= 0) {
      // a file from before the USD stop (no spend field) counts LEGACY_REQUEST_USD per request; a broken spend field
      // counts as the whole budget spent; never as nothing
      const usd = typeof j.usd === 'number' && Number.isFinite(j.usd) && j.usd >= 0 ? j.usd
        : !('usd' in j) ? Math.min(OPERATOR_DAILY_USD, j.requests * LEGACY_REQUEST_USD) : OPERATOR_DAILY_USD;
      return { day: j.day, requests: j.requests, usd };
    }
  } catch { /* none yet */ }
  return { day: today(now), requests: 0, usd: 0 };
}

function write(file: string, s: GrantState) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}
const usdText = (u: number) => u.toFixed(3);

/** Counts one live request against today's cap before it is sent. Throws (and counts nothing) when the cap is reached. */
export function takeRequest(file: string, now = Date.now(), limit = OPERATOR_DAILY_LIMIT): GrantState {
  const s = readGrant(file, now);
  if (s.requests >= limit) throw new Error(`operator grant: ${s.requests} of ${limit} live requests already used today (UTC); nothing was sent`);
  if (s.usd >= OPERATOR_DAILY_USD) throw new Error(`operator grant: about ${usdText(s.usd)} of ${OPERATOR_DAILY_USD} USD already spent today (UTC); nothing was sent`);
  const next = { day: s.day, requests: s.requests + 1, usd: s.usd };
  write(file, next);
  return next;
}

/** Counts the estimated cost of n credits against today's USD stop before they are minted. Throws (and counts
 *  nothing) when they would pass it. */
export function chargeCredits(file: string, n: number, now = Date.now(), capUsd = OPERATOR_DAILY_USD): GrantState {
  const s = readGrant(file, now), usd = Math.round((s.usd + n * CREDIT_USD) * 1e6) / 1e6;
  if (usd > capUsd + 1e-9) throw new Error(`operator grant: ${n} credits (about ${usdText(n * CREDIT_USD)} USD) would pass today's ${capUsd} USD stop (about ${usdText(s.usd)} USD spent, UTC); nothing was minted`);
  const next = { ...s, usd };
  write(file, next);
  return next;
}

/** Mints n blind tokens with the issuer key on this machine, after charging them to the day's USD stop in grantFile
 *  (required, so no caller can skip it). Refuses when the key file is missing (it must never create a new issuer key:
 *  the gateway would not accept tokens from it, and a second key would be confusing). */
export async function mintTokens(keyFile: string, n: number, grantFile: string, origin?: string[]): Promise<string[]> {
  if (!Number.isInteger(n) || n < 1 || n > 64) throw new Error('operator grant: 1 to 64 tokens per request');
  if (!grantFile) throw new Error('operator grant: no grant file to count the spend in');
  if (!fs.existsSync(keyFile)) throw new Error('operator grant: the credit issuer key is not on this machine');
  chargeCredits(grantFile, n);
  const issuer = await CreditIssuer.create({ keyFile, origin });
  const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(issuer.publicKeyBytes, origin)));
  const resps = await issuer.issue(pend.map((p) => p.request));
  const tokens = await Promise.all(pend.map((p, i) => p.finalize(resps[i])));
  // U-count: the gateway counts receipts of requests paid with these tokens as r0's own tests (ownTests.ts).
  recordOperatorTokens(path.join(path.dirname(grantFile), OPERATOR_TOKENS_FILE), tokens.map((t) => tokenId(t)!));
  return tokens;
}
