// ANCHOR-1min: the next anchoring round from a list's nextAt and interval. A copy of nextRound in anchorCheck.ts without
// its imports, so a page that only waits for a round (the black box page's first chunk) carries no hashing code; a
// test keeps the two the same.
/** When the next round really is: a list file is only rewritten when something changed, so its nextAt can lie in the
 *  past; rounds go on every `every` ms after it. */
export function nextRound(l: { nextAt: number; every?: number }, now: number): number {
  const e = l.every;
  if (l.nextAt >= now || !(typeof e === 'number' && e >= 1000 && e <= 86_400_000)) return l.nextAt;
  return l.nextAt + Math.ceil((now - l.nextAt) / e) * e;
}

