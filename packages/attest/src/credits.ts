// Client side of r0 unlinkable credits: Privacy Pass (RFC 9578) token type 2, publicly verifiable blind RSA
// (@cloudflare/privacypass-ts, Apache-2.0). The issuer signs a *blinded* message; the token the browser later spends
// carries a fresh random nonce and an unblinded signature that the issuer has never seen.
import { publicVerif, TokenChallenge, Token, TOKEN_TYPES } from '@cloudflare/privacypass-ts';
import { b64url, b64urlDecode, bytesToHex } from './bytes.ts';
import { sha256 } from '@noble/hashes/sha2.js';

const { Client, BlindRSAMode, TokenResponse } = publicVerif;
export const ISSUER_NAME = 'app.r0.computer';
export const ORIGIN_INFO = ['app.r0.computer'];
/** S1d part 2: Shielded invite tickets. A separate issuer key and its own origin, so a ticket is never a credit and a
 *  credit never a ticket. */
export const TICKET_ORIGIN = ['shielded-ticket.r0.computer'];
/** S1f: bought Shielded credits. Their own issuer key and origin: the free tier never signs them, and Shielded accepts
 *  nothing else, so "no free tier" holds without the gateway telling free and bought Verified credits apart. */
export const SHIELDED_CREDIT_ORIGIN = ['shielded-credit.r0.computer'];
/** S1-dev: Shielded tickets for programs (SDK, local endpoint, r0 code). A fifth key and origin, so the gateway counts
 *  program messages against their own daily cap without learning which invite code or program sent them. */
export const PROGRAM_TICKET_ORIGIN = ['shielded-program-ticket.r0.computer'];

export function challenge(origin: string[] = ORIGIN_INFO): InstanceType<typeof TokenChallenge> {
  // Empty redemption context => tokens can be fetched ahead of time and are not tied to a session.
  return new TokenChallenge(TOKEN_TYPES.BLIND_RSA.value, ISSUER_NAME, new Uint8Array(), origin);
}

export interface PendingToken { request: Uint8Array; finalize(resp: Uint8Array): Promise<string>; /** what is needed to finalize later, after a reload (secret: it links the request to the token) */ save(): SavedPending }
export interface SavedPending { t: string; i: string }

/** Prepares one blinded token request against the issuer public key (SPKI, RSASSA-PSS encoded). */
export async function prepareToken(issuerPublicKey: Uint8Array, origin: string[] = ORIGIN_INFO): Promise<PendingToken> {
  const client = new Client(BlindRSAMode.PSS);
  const req = await client.createTokenRequest(challenge(origin), issuerPublicKey);
  return {
    request: req.serialize(),
    save() { const f = (client as any).finData; return { t: b64url(f.tokenInput), i: b64url(f.inv) }; },
    async finalize(resp: Uint8Array) {
      const tok = await client.finalize(TokenResponse.deserialize(resp));
      return b64url(tok.serialize());
    },
  };
}

/** U-payresume: turns responses into tokens for requests prepared before a reload. */
export async function finalizeSaved(issuerPublicKey: Uint8Array, saved: SavedPending[], responses: Uint8Array[], origin: string[] = ORIGIN_INFO): Promise<string[]> {
  if (saved.length !== responses.length) throw new Error('wrong number of credits in the answer');
  const keyed = new Client(BlindRSAMode.PSS);
  await keyed.createTokenRequest(challenge(origin), issuerPublicKey); // only to import the issuer key the way the library does
  const pkIssuer = (keyed as any).finData.pkIssuer;
  return Promise.all(saved.map(async (s, i) => {
    const client = new Client(BlindRSAMode.PSS), tokenInput = b64urlDecode(s.t);
    (client as any).finData = { tokenInput, authInput: { serialize: () => tokenInput }, inv: b64urlDecode(s.i), pkIssuer };
    return b64url((await client.finalize(TokenResponse.deserialize(responses[i]))).serialize());
  }));
}

/** The id the gateway keeps for a spent token: SHA-256 of its nonce (bytes 2..34 of the token). */
export function spentId(t: string): string { return bytesToHex(sha256(b64urlDecode(t).subarray(2, 34))); }

export function decodeToken(t: string) {
  return Token.deserialize(TOKEN_TYPES.BLIND_RSA, b64urlDecode(t));
}

/** The issuer key a token was signed for: its token_key_id field (bytes 66..98), SHA-256 of the issuer's public key. */
export function tokenKeyId(t: string): string | undefined {
  try { const b = b64urlDecode(t); return b.length >= 98 ? bytesToHex(b.subarray(66, 98)) : undefined; } catch { return undefined; }
}
/** The key id of an issuer public key as /config gives it (base64url SPKI): what its tokens carry in token_key_id. */
export function issuerKeyId(issuerKey: string): string { return bytesToHex(sha256(b64urlDecode(issuerKey))); }
