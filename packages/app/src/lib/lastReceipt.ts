// U-starter: the newest answer that carries a receipt, searched on this device only (chats are read from the vault).
import type { Chat, Msg } from './chats.ts';
import * as chats from './chats.ts';

export interface LastReceipt { msg: Msg; chatTitle: string }

/** Newest receipt in the given chats (compare-mode second answers count too). Pure, for tests. */
export function findLastReceipt(list: Chat[]): LastReceipt | undefined {
  let best: LastReceipt | undefined;
  for (const c of list) for (const m of c.messages) for (const x of [m, m.alt]) {
    if (x?.role === 'assistant' && x.receipt && (!best || x.at > best.msg.at)) best = { msg: x, chatTitle: c.title };
  }
  return best;
}

/** Reads chats newest first and stops at the first one that has a receipt (index is sorted by last change). */
export async function lastReceipt(max = 50): Promise<LastReceipt | undefined> {
  for (const i of (await chats.index()).slice(0, max)) {
    const c = await chats.load(i.id);
    const hit = c && findLastReceipt([c]);
    if (hit) return hit;
  }
  return undefined;
}
