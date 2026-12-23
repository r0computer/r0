// U-share: a commitment to each message of an answered conversation on its own, so one answer (or the last question
// and its answer) can be shown and checked against the receipt without giving away anything else.
//
//   part i     = the i-th message as receipts record it ({role, content}); the answer is the last part
//   salt_i     = sha256("r0-part v1:" + i || receipt salt)       one-way: revealing salt_i reveals no other part
//   leaf_i     = sha256(salt_i || canonical({role, content}))
//   partsHash  = sha256(canonical({v: 1, roles, leaves, uses}))   signed into the receipt core
//
// `roles` and `leaves` of every part are public in a shared link: a viewer sees how many messages (and of which kind)
// were left out, never their text. `uses` records, at the moment the answer arrived, what went with the question
// (persona, notes, documents, keldrin records, pictures, web search), so a shared link cannot leave it out later.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, enc, concat } from './bytes.ts';
import { canonical } from './receipt.ts';

export const USES = ['persona', 'notes', 'document', 'record', 'image', 'search', 'tools'] as const;
export type Use = typeof USES[number];
export const PART_ROLES = ['system', 'user', 'assistant', 'tool'] as const;
export const MAX_PARTS = 1000;

export interface Parts { roles: string[]; leaves: string[]; uses: Use[] }

/** The uses in a fixed order without repeats; anything unknown is dropped. */
export function normUses(u: readonly string[] | undefined): Use[] {
  const s = new Set(u ?? []);
  return USES.filter((x) => s.has(x));
}

export function partSalt(salt: Uint8Array, i: number): string {
  return bytesToHex(sha256(concat(enc.encode(`r0-part v1:${i}`), salt)));
}

export function partLeaf(partSaltHex: string, role: string, content: string): string {
  return bytesToHex(sha256(concat(hexToBytes(partSaltHex), enc.encode(canonical({ role, content })))));
}

/** The parts of a conversation: every message, then the answer. */
export function partsOf(salt: Uint8Array, messages: { role: string; content: string }[], answer: string, uses?: readonly string[]): Parts {
  const all = [...messages, { role: 'assistant', content: answer }];
  return { roles: all.map((m) => m.role), leaves: all.map((m, i) => partLeaf(partSalt(salt, i), m.role, m.content)), uses: normUses(uses) };
}

export function partsHash(p: Parts): string {
  return bytesToHex(sha256(enc.encode(canonical({ v: 1, roles: p.roles, leaves: p.leaves, uses: normUses(p.uses) }))));
}

/** Strict shape check for parts that came from outside (a shared link). */
export function validParts(x: unknown): x is Parts {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const p = x as Record<string, unknown>;
  if (Object.keys(p).some((k) => !['roles', 'leaves', 'uses'].includes(k))) return false;
  if (!Array.isArray(p.roles) || !Array.isArray(p.leaves) || !Array.isArray(p.uses)) return false;
  if (p.roles.length < 1 || p.roles.length > MAX_PARTS || p.roles.length !== p.leaves.length) return false;
  if (!p.roles.every((r) => (PART_ROLES as readonly unknown[]).includes(r))) return false;
  if (!p.leaves.every((l) => typeof l === 'string' && /^[0-9a-f]{64}$/.test(l))) return false;
  if (p.uses.length > USES.length || !p.uses.every((u) => (USES as readonly unknown[]).includes(u)) || new Set(p.uses).size !== p.uses.length) return false;
  return true;
}
