// SA-firstload: deployed compose files kept on this device, keyed by their SHA-256 (the hash the enclave signs in its
// deploy log). A kept file is used only when it still hashes to the signed value, and a downloaded file is kept only
// when it does, so this copy can save a download but can never make a check pass. Public files only (from the deploy
// repository); the panic button clears them with r0's other settings (prefix r0-).
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, b64url, b64urlDecode } from '../../../attest/src/bytes.ts';

export const COMPOSE_KEY = 'r0-compose-v1';
/** Limits: a few model deployments' worth; larger files are not kept. */
export const MAX_FILES = 16, MAX_FILE_BYTES = 256_000, MAX_TOTAL_CHARS = 1_500_000;

type Kept = { v: 1; files: [sha: string, data: string][] };

function load(): Kept {
  try {
    const v = JSON.parse(localStorage.getItem(COMPOSE_KEY) ?? 'null');
    if (v?.v === 1 && Array.isArray(v.files)) return { v: 1, files: v.files.filter((f: unknown) => Array.isArray(f) && typeof f[0] === 'string' && typeof f[1] === 'string') };
  } catch { /* blocked or damaged: start empty */ }
  return { v: 1, files: [] };
}

const isSha = (s: string | undefined): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);

/** The kept file whose SHA-256 is `sha`, or undefined (also when the kept copy no longer matches: it is dropped). */
export function keptCompose(sha: string | undefined): Uint8Array | undefined {
  if (!isSha(sha)) return undefined;
  const k = load(), hit = k.files.find((f) => f[0] === sha);
  if (!hit) return undefined;
  try {
    const bytes = b64urlDecode(hit[1]);
    if (bytesToHex(sha256(bytes)) === sha) return bytes;
  } catch { /* damaged entry */ }
  save({ v: 1, files: k.files.filter((f) => f[0] !== sha) });
  return undefined;
}

/** Keeps `bytes` when they hash to `sha` and fit the limits; the oldest files go first. */
export function keepCompose(sha: string | undefined, bytes: Uint8Array): void {
  if (!isSha(sha) || bytes.length > MAX_FILE_BYTES || bytesToHex(sha256(bytes)) !== sha) return;
  const files = load().files.filter((f) => f[0] !== sha);
  files.push([sha, b64url(bytes)]);
  while (files.length > MAX_FILES || (files.length > 1 && files.reduce((n, f) => n + f[1].length, 0) > MAX_TOTAL_CHARS)) files.shift();
  save({ v: 1, files });
}

function save(k: Kept): void {
  try { localStorage.setItem(COMPOSE_KEY, JSON.stringify(k)); } catch { /* full or private mode: download next time */ }
}

/** SA-quota: writes r0 relies on for safety (logged blocks, key log baseline and copy, recheck time) must not lose
 *  their place to this cache. On a full store the kept compose files (only a saved download) are dropped and the
 *  write is tried once more. Returns whether the value was stored; never throws. */
export function storeImportant(key: string, value: string): boolean {
  try { localStorage.setItem(key, value); return true; } catch { /* full: make room below */ }
  try { localStorage.removeItem(COMPOSE_KEY); localStorage.setItem(key, value); return true; } catch { return false; }
}
