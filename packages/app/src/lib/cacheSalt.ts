// Item 147: per-chat prompt-cache salt. Inference engines keep a prefix (KV) cache shared by every user of a model:
// a request that starts with the same tokens as an earlier one is answered faster, and another user who can time
// requests can learn whether, and which, prompts were sent (arXiv 2409.20002). Attestation does not cover this: it is
// a channel between users of the same enclave. r0 starts the first system message of every request with a random tag
// fixed for the chat, so no other user's request can share a cache block with it, while the chat's own later turns
// still reuse the cache. Providers whose sealed protocol scopes the cache (user_cache_secret) do not need it.
// A device setting, on by default, not synced.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '../../../attest/src/bytes.ts';

const KEY = 'r0-cache-salt'; // '0' off; anything else on

export function cacheSaltOn(): boolean { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } }
export function setCacheSaltOn(on: boolean): void { try { on ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, '0'); } catch { /* storage blocked */ } }

/** The tag for a chat, from its own random salt secret (so every turn of the chat starts the same way). 96 bits, hex. */
export function saltTag(saltSecret: string): string {
  return bytesToHex(sha256(new TextEncoder().encode('r0 prompt cache salt v1:' + saltSecret))).slice(0, 24);
}

/** The line that starts the first system message, worded so the model treats it as meaningless. */
export { saltLine, SALT_RE } from '../../../attest/src/cacheTag.ts';
