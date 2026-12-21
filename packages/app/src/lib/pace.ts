// Steady answer pace (item 64): the gateway sends a streamed answer at a fixed rate, with padding when the model is
// quiet, so the relay sees neither when words were written nor pauses. A device setting, not synced.
// Costs data: about 160 KB per second while the model is quiet, more for fast answers (4 MB of padding at the full rate, then a slow pace, at most 16 MB per
// answer). Default (item 72): on, unless the browser asks to save data (Save-Data); an explicit choice always wins.
const KEY = 'r0-pace';          // '1' on, '0' off: the user's own choice
const LEGACY_OFF = 'r0-pace-off'; // item 64 stored only "off"

export function saveDataRequested(): boolean {
  try { return (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true; } catch { return false; }
}

/** The user's explicit choice, if any. */
export function paceChoice(): boolean | undefined {
  try {
    const v = localStorage.getItem(KEY);
    if (v === '1') return true;
    if (v === '0') return false;
    if (localStorage.getItem(LEGACY_OFF) === '1') return false;
  } catch { /* storage blocked */ }
  return undefined;
}

export function paceOn(): boolean { return paceChoice() ?? !saveDataRequested(); }

export function setPaceOn(on: boolean): void {
  try { localStorage.setItem(KEY, on ? '1' : '0'); localStorage.removeItem(LEGACY_OFF); } catch { /* storage blocked */ }
}
