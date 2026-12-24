// Issuer + redeemer for r0 credits (Privacy Pass token type 2, blind RSA, RFC 9578).
// Unlinkability: at issuance the server sees only a blinded message; at redemption it sees a token whose nonce and
// signature were never shown to it before. The only state kept at redemption is sha256(token nonce) for double-spend
// protection. Nothing is stored at issuance except aggregate counters.
import { publicVerif, TOKEN_TYPES, Token } from '@cloudflare/privacypass-ts';
import { createHash, webcrypto, createPrivateKey, createPublicKey, privateDecrypt, constants, type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import { challenge, ISSUER_NAME, ORIGIN_INFO } from '../../attest/src/credits.ts';
import { b64urlDecode, b64url } from '../../attest/src/bytes.ts';

const { Issuer, Origin, BlindRSAMode, TokenRequest, TokenResponse, getPublicKeyBytes } = publicVerif;

export interface SpentStore { has(id: string): boolean; add(id: string): void; delete?(id: string): void }

export class FileSpentStore implements SpentStore {
  private set = new Set<string>();
  constructor(private path?: string) {
    if (path && fs.existsSync(path)) for (const l of fs.readFileSync(path, 'utf8').split('\n')) { if (l.startsWith('-')) this.set.delete(l.slice(1)); else if (l) this.set.add(l); }
  }
  has(id: string) { return this.set.has(id); }
  delete(id: string) { this.set.delete(id); if (this.path) fs.appendFileSync(this.path, '-' + id + '\n', { mode: 0o600 }); }
  add(id: string) { this.set.add(id); if (this.path) fs.appendFileSync(this.path, id + '\n', { mode: 0o600 }); }
}

export class CreditIssuer {
  private native?: { key: KeyObject; n: bigint; e: bigint; len: number; keyId: number };
  private constructor(private issuer: InstanceType<typeof Issuer>, public publicKeyBytes: Uint8Array, private spent: SpentStore, private origin: string[] = ORIGIN_INFO) {}

  /** Native RSA (OpenSSL, CRT) for the blind signature s = m^d mod n; ~100x faster than BigInt. */
  private async nativeKey() {
    if (this.native) return this.native;
    const subtle = webcrypto.subtle as any;
    const jwk = await subtle.exportKey('jwk', (this.issuer as any).privateKey);
    const key = createPrivateKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e, d: jwk.d, p: jwk.p, q: jwk.q, dp: jwk.dp, dq: jwk.dq, qi: jwk.qi }, format: 'jwk' });
    const big = (b: string) => BigInt('0x' + Buffer.from(b, 'base64url').toString('hex'));
    const n = big(jwk.n), e = big(jwk.e);
    const keyId = (await this.issuer.tokenKeyID())[31];
    return (this.native = { key, n, e, len: Buffer.from(jwk.n, 'base64url').length, keyId });
  }

  /** `origin`: the origin info tokens are bound to (credits by default; Shielded tickets use TICKET_ORIGIN with their own key). */
  static async create(opts: { keyFile?: string; spent?: SpentStore; origin?: string[] } = {}): Promise<CreditIssuer> {
    let kp: CryptoKeyPair | undefined;
    const subtle = webcrypto.subtle as unknown as SubtleCrypto;
    const alg = { name: 'RSA-PSS', hash: 'SHA-384' };
    if (opts.keyFile && fs.existsSync(opts.keyFile)) {
      const j = JSON.parse(fs.readFileSync(opts.keyFile, 'utf8'));
      kp = {
        privateKey: await subtle.importKey('jwk', j.priv, alg, true, ['sign']),
        publicKey: await subtle.importKey('jwk', j.pub, alg, true, ['verify']),
      } as CryptoKeyPair;
    } else {
      kp = await Issuer.generateKey(BlindRSAMode.PSS, { modulusLength: 2048, publicExponent: Uint8Array.from([1, 0, 1]) });
      if (opts.keyFile) fs.writeFileSync(opts.keyFile, JSON.stringify({ priv: await subtle.exportKey('jwk', kp.privateKey), pub: await subtle.exportKey('jwk', kp.publicKey) }), { mode: 0o600 });
    }
    const issuer = new Issuer(BlindRSAMode.PSS, ISSUER_NAME, kp.privateKey, kp.publicKey);
    return new CreditIssuer(issuer, await getPublicKeyBytes(kp.publicKey), opts.spent ?? new FileSpentStore(), opts.origin);
  }

  async publicJwk(): Promise<JsonWebKey> { return (webcrypto.subtle as any).exportKey('jwk', this.issuer.publicKey); }

  get publicKeyB64() { return b64url(this.publicKeyBytes); }

  /** Signs blinded token requests. Caller must already have checked payment / free-tier allowance. */
  async issue(requests: Uint8Array[]): Promise<Uint8Array[]> {
    const k = await this.nativeKey();
    const out: Uint8Array[] = [];
    const modpow = (b: bigint, x: bigint, m: bigint) => { let r = 1n; b %= m; while (x > 0n) { if (x & 1n) r = (r * b) % m; b = (b * b) % m; x >>= 1n; } return r; };
    for (const r of requests) {
      const req = TokenRequest.deserialize(TOKEN_TYPES.BLIND_RSA, r);
      if (req.truncatedTokenKeyId !== k.keyId) throw new Error('token request for another key');
      const m = Buffer.from(req.blindedMsg);
      if (m.length !== k.len || BigInt('0x' + m.toString('hex')) >= k.n) throw new Error('blinded message out of range');
      const sig = privateDecrypt({ key: k.key, padding: constants.RSA_NO_PADDING }, m);
      // fault-attack check (RFC 9474 BlindSign step 3): s^e mod n == m
      if (modpow(BigInt('0x' + sig.toString('hex')), k.e, k.n) !== BigInt('0x' + m.toString('hex'))) throw new Error('signing fault');
      out.push(new TokenResponse(new Uint8Array(sig)).serialize());
    }
    return out;
  }

  isSpent(id: string): boolean { return this.spent.has(id); }

  /** Un-burns tokens when the upstream failed before answering, so the user can spend them again. */
  release(ids: string[]) { for (const id of ids) this.spent.delete?.(id); }

  /** Verifies and burns tokens. Returns false (and burns nothing) if any token is invalid or already spent. */
  async redeem(tokens: string[]): Promise<{ ok: boolean; reason?: string; ids?: string[] }> {
    const v = await this.check(tokens);
    if (!v.ok) return v;
    const ids = v.ids!;
    // The signature checks above wait, so another request with some of the same tokens may have finished meanwhile.
    // Check again and burn all in one step, with nothing awaited in between.
    if (ids.some((id) => this.spent.has(id))) return { ok: false, reason: 'token already spent' };
    for (const id of ids) this.spent.add(id);
    return { ok: true, ids };
  }

  /** The digest of this key's token challenge (it names the origin). */
  challengeDigest(): Buffer { return createHash('sha256').update(challenge(this.origin).serialize()).digest(); }

  /** M1: verifies tokens without burning them (signature, challenge, not spent, no duplicates). */
  async check(tokens: string[]): Promise<{ ok: boolean; reason?: string; ids?: string[] }> {
    const ids: string[] = [];
    const origin = new Origin(BlindRSAMode.PSS, this.origin);
    const chal = createHash('sha256').update(challenge(this.origin).serialize()).digest();
    for (const t of tokens) {
      let tok: InstanceType<typeof Token>;
      try { tok = Token.deserialize(TOKEN_TYPES.BLIND_RSA, b64urlDecode(t)); } catch { return { ok: false, reason: 'malformed token' }; }
      if (!Buffer.from(tok.authInput.challengeDigest).equals(chal)) return { ok: false, reason: 'wrong challenge' };
      if (!(await origin.verify(tok, this.issuer.publicKey))) return { ok: false, reason: 'invalid token' };
      const id = idOfNonce(tok.authInput.nonce);
      if (this.spent.has(id) || ids.includes(id)) return { ok: false, reason: 'token already spent' };
      ids.push(id);
    }
    return { ok: true, ids };
  }
}

const idOfNonce = (nonce: Uint8Array) => createHash('sha256').update(nonce).digest('hex');
/** The id a token is burned under (sha256 of its nonce), or undefined for a malformed token. U-count: the operator
 *  grant writes the ids of the tokens it mints, so the gateway can tell its own test requests apart. */
export function tokenId(t: string): string | undefined {
  try { return idOfNonce(Token.deserialize(TOKEN_TYPES.BLIND_RSA, b64urlDecode(t)).authInput.nonce); } catch { return undefined; }
}

/** MAIN2-b: credits from several keys spend on the same routes. A spend goes to the one key all its tokens were made
 *  for (their challenge names the origin); mixed tokens are refused. Only keys passed here spend: free and test credits
 *  (the main key) always, mainnet credits only once their key exists (main2Gate open). */
export class SpendKeys {
  constructor(private main: CreditIssuer, private extra: () => CreditIssuer[] = () => []) {}
  private pick(tokens: string[]): CreditIssuer | undefined {
    const all = [this.main, ...this.extra()];
    let found: CreditIssuer | undefined;
    for (const t of tokens) {
      let d: Buffer;
      try { d = Buffer.from(Token.deserialize(TOKEN_TYPES.BLIND_RSA, b64urlDecode(t)).authInput.challengeDigest); } catch { return this.main; } // the main key reports it as malformed
      const k = all.find((i) => i.challengeDigest().equals(d));
      if (!k) return this.main; // the main key reports the wrong challenge
      if (found && k !== found) return undefined; // two kinds in one message
      found = k;
    }
    return found ?? this.main;
  }
  /** `key`: the one key that burned these tokens; release() un-burns them there only. */
  async redeem(tokens: string[]): Promise<{ ok: boolean; reason?: string; ids?: string[]; key?: CreditIssuer }> { const k = this.pick(tokens); return k ? { ...(await k.redeem(tokens)), key: k } : { ok: false, reason: 'credits of two kinds in one message' }; }
  /** SEC-self (review B1): only on the key that redeemed. Token ids are sha256 of a nonce the client picks, so the same
   *  id can exist under two keys; un-burning on every key let a refused message with a free credit revive an already
   *  spent mainnet credit of the same nonce, again and again. */
  release(ids: string[], key: CreditIssuer | undefined) { key?.release(ids); }
}
