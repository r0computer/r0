// U-restart: a provider's checked model list, kept on disk so a restart does not take r0 offline while every model is
// checked again (up to a minute). Only entries whose last full check is recent are used, with the time of that check;
// a new round starts at once and replaces them. Every browser still checks an enclave itself before it sends.
import fs from 'node:fs';

/** As long as a listed model may stay without a new verdict (two hourly rounds). */
export const KEEP_SAVED_MS = 2 * 3600_000;

export function loadList<T extends { id: string; checkedAt?: string }>(file: string | undefined, now: number, known: (id: string) => boolean): T[] {
  if (!file) return [];
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (Array.isArray(list) ? list : []).filter((m) => {
      const age = now - Date.parse(m?.checkedAt);
      return typeof m?.id === 'string' && known(m.id) && age >= 0 && age < KEEP_SAVED_MS;
    });
  } catch { return []; } // first start, or unreadable: the round fills the list
}
export function saveList(file: string | undefined, list: object[]): void {
  if (!file) return;
  try { fs.writeFileSync(file + '.tmp', JSON.stringify(list), { mode: 0o600 }); fs.renameSync(file + '.tmp', file); } catch { /* the next start waits for the round */ }
}
