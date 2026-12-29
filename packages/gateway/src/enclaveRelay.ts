// PHALA-relay: what the gateway knows about the enclave relay at Phala Cloud. Off unless R0_ENCLAVE_RELAY is set.
//   R0_ENCLAVE_RELAY             JSON {origin, tlsOrigin, appContract, chainId, owner}: given to apps in /config (they check
//                                it all). PHALA-relay2: origin is Phala's gateway, tlsOrigin Phala's pass-through ("s")
//                                port; both must be under phala.network, so the connection is opened by Phala and never
//                                by a server of r0's that could see addresses (local test addresses aside).
//   R0_ENCLAVE_RELAY_COMPOSE     the approved compose hashes (comma-separated), written to the public key log
//   R0_ENCLAVE_RELAY_TOKEN_SHA256  SHA-256 (hex) of the relay's token; the token itself lives only in the enclave
//   R0_ENCLAVE_RELAY_LIMIT       requests a minute from the enclave relay in all (default 6000)
//   R0_RELAY_ON=1                set only when TASK.md has the line RELAY ON: the enclave relay becomes the default
import { createHash, timingSafeEqual } from 'node:crypto';
import type { EnclaveRelayInfo } from '../../attest/src/relayEnclave.ts';

export interface EnclaveRelaySetup { info: EnclaveRelayInfo; composes: string[]; tokenSha256?: string; limitPerMin: number }

export function enclaveRelayFromEnv(env: Record<string, string | undefined>): EnclaveRelaySetup | undefined {
  if (!env.R0_ENCLAVE_RELAY) return undefined;
  const j = JSON.parse(env.R0_ENCLAVE_RELAY);
  const origin = checkPhalaOrigin(j.origin, 'origin');
  const tlsOrigin = j.tlsOrigin === undefined ? undefined : checkPhalaOrigin(j.tlsOrigin, 'tlsOrigin');
  if (!/^0x[0-9a-fA-F]{40}$/.test(j.appContract) || !/^0x[0-9a-fA-F]{40}$/.test(j.owner) || !Number.isInteger(j.chainId)) throw new Error('R0_ENCLAVE_RELAY needs appContract, owner (addresses) and chainId');
  const composes = String(env.R0_ENCLAVE_RELAY_COMPOSE ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (!composes.length || composes.some((c) => !/^[0-9a-f]{64}$/.test(c))) throw new Error('R0_ENCLAVE_RELAY_COMPOSE must list compose hashes (64 hex)');
  const tokenSha256 = env.R0_ENCLAVE_RELAY_TOKEN_SHA256?.toLowerCase();
  if (tokenSha256 !== undefined && !/^[0-9a-f]{64}$/.test(tokenSha256)) throw new Error('R0_ENCLAVE_RELAY_TOKEN_SHA256 must be 64 hex');
  const limitPerMin = Number(env.R0_ENCLAVE_RELAY_LIMIT ?? 6000);
  return { info: { origin, ...(tlsOrigin ? { tlsOrigin } : {}), appContract: j.appContract, chainId: j.chainId, owner: j.owner, ...(env.R0_RELAY_ON === '1' ? { default: true } : {}) }, composes, tokenSha256, limitPerMin };
}

/** PHALA-relay2: an https origin under phala.network (Phala's gateway opens the connection), or a local test address. */
export function checkPhalaOrigin(u: unknown, name: string): string {
  let x: URL;
  try { x = new URL(String(u)); } catch { throw new Error(`R0_ENCLAVE_RELAY.${name} is not a URL`); }
  if (x.protocol === 'http:' && /^(127\.0\.0\.1|localhost)$/.test(x.hostname)) return x.origin;
  if (x.protocol === 'https:' && /^(127\.0\.0\.1|localhost)$/.test(x.hostname)) return x.origin;
  if (x.protocol !== 'https:') throw new Error(`R0_ENCLAVE_RELAY.${name} must be https`);
  if (!/(^|\.)phala\.network$/.test(x.hostname) || x.hostname === 'phala.network') throw new Error(`R0_ENCLAVE_RELAY.${name} must be a Phala gateway address under phala.network (Phala opens the connection, not a server of r0's)`);
  return x.origin;
}

/** True when `token` is the enclave relay's (compared by hash, in constant time). */
export function isEnclaveRelay(tokenSha256: string | undefined, token: string | undefined): boolean {
  if (!tokenSha256 || !token) return false;
  const a = createHash('sha256').update(token).digest(), b = Buffer.from(tokenSha256, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
