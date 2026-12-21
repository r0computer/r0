// U-unfinished: text typed into a form (persona, folder instructions) and pictures made in the image tool stay in this
// tab's memory when their sheet is closed by a stray tap, a swipe or Back, and are there again when it is opened. Never
// written anywhere; gone when r0 locks, is wiped, or the tab closes.
const kept = new Map<string, unknown>();
const onClear = new Map<string, () => void>();

export const keptFor = <T>(key: string): T | undefined => kept.get(key) as T | undefined;
/** `gone` runs when the entry is dropped (to free what it holds). */
export function keep(key: string, value: unknown, gone?: () => void): void { kept.set(key, value); if (gone) onClear.set(key, gone); }
export function drop(key: string): void { kept.delete(key); const f = onClear.get(key); onClear.delete(key); f?.(); }
export function dropAll(): void { for (const k of [...kept.keys()]) drop(k); }
