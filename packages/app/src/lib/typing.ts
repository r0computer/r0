// Browser typing helpers (item 114). Chrome's Enhanced spell check and Edge's Microsoft Editor send the text of
// a field to Google or Microsoft to check it; built-in writing suggestions can do the same. r0 turns spell check
// and writing suggestions off on every field that holds chat text, and asks the browser not to keep form history.
// The user can turn spell check back on (Settings); that is a device setting, not synced. Basic spell check runs
// on the device, but a page cannot tell which kind the browser uses, so r0 does not guess.
const KEY = 'r0-spellcheck';
export function spellcheckOn(): boolean { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } }
export function setSpellcheckOn(on: boolean): void {
  try { on ? localStorage.setItem(KEY, '1') : localStorage.removeItem(KEY); } catch { /* storage blocked */ }
  for (const f of subs) f();
}
const subs = new Set<() => void>();
export function onSpellcheckChange(f: () => void): () => void { subs.add(f); return () => subs.delete(f); }

/** Attributes for a field that holds chat text (message, persona prompt, names, search). */
// Review 116: Preact sets a DOM property when one exists; Chromium's autocorrect property is a boolean, and the string
// 'off' is truthy (it turned autocorrect on). NIGHT-53a: but WebKit (Safari, every iPhone browser) has no such property,
// and there Preact turned false into no attribute at all, so autocorrect stayed on. The key autoCorrect is not a DOM
// property in any browser, so Preact always writes the attribute autocorrect="off" (HTML attribute names ignore case),
// which Chromium's boolean property reads as false.
export function textFieldProps(spell = spellcheckOn()): Record<string, string | boolean> {
  return { spellcheck: spell, writingsuggestions: 'false', autocomplete: 'off', autoCorrect: 'off', autocapitalize: 'sentences' };
}

/** Attributes for a field that holds code-like text (addresses, signatures, links, receipts, amounts): spell check is
 *  always off there (SA-fields; the Settings choice is for prose, and a signature sent to a spelling server can name a
 *  wallet). */
export const CODE_FIELD: Record<string, string | boolean> = { spellcheck: false, writingsuggestions: 'false', autocomplete: 'off', autoCorrect: 'off', autocapitalize: 'off' };
