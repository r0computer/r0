// The spans the drawing can show and the time words around it. The geometry itself is in dayTree.ts (PROOF-tree).
export { dayTree, nearest, polar, type Item, type Twig } from './dayTree.ts';

export const DAY = 86_400;
/** The time spans the drawing can show: 24 h, or wider when the last 24 h has no receipt batch (X1-empty). */
export const SPANS = [DAY, 3 * DAY, 7 * DAY];
/** The smallest span that holds the newest receipt batch (its age in seconds), at most 7 days. */
export const spanFor = (newestAge: number | undefined) => SPANS.find((s) => newestAge !== undefined && newestAge <= s) ?? SPANS.at(-1)!;
export const spanName = (span: number) => (span <= DAY ? '24 hours' : `${Math.round(span / DAY)} days`);
/** The time words around the circle, oldest first and "now" last (dayTree's `names`). */
export const names = (span = DAY): [number, string][] => span > DAY
  ? [...Array.from({ length: Math.round(span / DAY) }, (_, i): [number, string] => [span - i * DAY, `${Math.round(span / DAY) - i}d`]), [0, 'now']]
  : [[DAY, '24h'], [18 * 3600, '18h'], [12 * 3600, '12h'], [6 * 3600, '6h'], [3600, '1h'], [0, 'now']];
