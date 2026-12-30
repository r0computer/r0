// NIGHT-52a: Settings > Contrast. "Stronger" gives every border at least 3:1 and grey text at least 9:1 on black, as
// tokens.css does for a device set to "Increase contrast" (prefers-contrast: more; phones whose browser passes no such
// setting on, as Chrome on Android, can choose it here). A device setting, not synced. Like the text size it is a
// constructed style sheet, not an attribute or <style> element: the page watch reports those when they change.
const KEY = 'r0-contrast';
export const CONTRASTS = [{ value: 'auto', label: 'Standard (follows your device)' }, { value: 'more', label: 'Stronger' }];
/** Same values as the prefers-contrast: more block in tokens.css (contrast.test.ts compares them). */
export const STRONGER = '--line: #6b6b6b; --line-strong: #9a9a9a; --mut: #c4c4c4; --mut-s: #c4c4c4; --edge: #6b6b6b; --icon: #d0d0d0; --dot-off: #b0b0b0; --fg: #f2f2f2; --code-com: #b0b0b0;';
const valid = (v: string | null | undefined) => (v === 'more' ? 'more' : 'auto');

export function contrast(): string { try { return valid(localStorage.getItem(KEY)); } catch { return 'auto'; } }

let sheet: CSSStyleSheet | undefined;
/** Applies the saved (or given) choice. Browsers without constructed sheets keep the standard look (or the device's). */
export function applyContrast(v = contrast(), doc: Document = document): void {
  try {
    if (!sheet) { if (v === 'auto') return; sheet = new CSSStyleSheet(); doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet]; }
    // not for print: paper keeps its own colours (tokens.css @media print)
    sheet.replaceSync(v === 'more' ? `@media screen { :root { ${STRONGER} } }` : '');
  } catch { /* not supported */ }
}
export function setContrast(v: string): void {
  const s = valid(v);
  try { s === 'auto' ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, s); } catch { /* storage blocked: for this visit only */ }
  applyContrast(s);
}
