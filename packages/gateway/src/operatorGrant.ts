// Operator test grant (P1e): credits for the operator's own live smoke tests, minted on the server itself.
// There is no network route for this at all: a local tool reads the credit issuer's key from ~/work/.secrets and
// blind-signs tokens in-process, so nothing can be asked for through nginx, the relay or the gateway port. The public
// free tier is not touched (its per-IP counter lives in the gateway process and is unchanged).
// Hard cap: OPERATOR_DAILY_LIMIT live requests per UTC day, counted in a small file in the data directory.
import fs from 'node:fs';
import path from 'node:path';
import { CreditIssuer } from './credits.ts';
import { prepareToken } from '../../attest/src/credits.ts';

export const OPERATOR_DAILY_LIMIT = 40;

export interface GrantState { day: string; requests: number }

const today = (now: number) => new Date(now).toISOString().slice(0, 10);

/** Reads the counter; a missing, unreadable or old file counts as zero for today. */
export function readGrant(file: string, now = Date.now()): GrantState {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j && j.day === today(now) && Number.isInteger(j.requests) && j.requests >= 0) return { day: j.day, requests: j.requests };
  } catch { /* none yet */ }
  return { day: today(now), requests: 0 };
}

/** Counts one live request against today's cap before it is sent. Throws (and counts nothing) when the cap is reached. */
export function takeRequest(file: string, now = Date.now(), limit = OPERATOR_DAILY_LIMIT): GrantState {
  const s = readGrant(file, now);
  if (s.requests >= limit) throw new Error(`operator grant: ${s.requests} of ${limit} live requests already used today (UTC); nothing was sent`);
  const next = { day: s.day, requests: s.requests + 1 };
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  return next;
}

/** Mints n blind tokens with the issuer key on this machine. Refuses when the key file is missing (it must never create
 *  a new issuer key: the gateway would not accept tokens from it, and a second key would be confusing). */
export async function mintTokens(keyFile: string, n: number, origin?: string[]): Promise<string[]> {
  if (!Number.isInteger(n) || n < 1 || n > 64) throw new Error('operator grant: 1 to 64 tokens per request');
  if (!fs.existsSync(keyFile)) throw new Error('operator grant: the credit issuer key is not on this machine');
  const issuer = await CreditIssuer.create({ keyFile, origin });
  const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(issuer.publicKeyBytes, origin)));
  const resps = await issuer.issue(pend.map((p) => p.request));
  return Promise.all(pend.map((p, i) => p.finalize(resps[i])));
}
