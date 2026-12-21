// U-textsize: every text size in the app is in rem, so it follows the text size set in the browser. This setting makes
// it larger on top of that. A device setting, not synced. It is a constructed style sheet, not an attribute or <style>
// element: the page watch reports those when they change.
const KEY = 'r0-textsize';
export const TEXT_SIZES = [{ value: '100', label: 'Standard' }, { value: '115', label: 'Large' }, { value: '130', label: 'Larger' }];
const valid = (v: string | null | undefined) => (TEXT_SIZES.some((s) => s.value === v) ? v! : '100');

export function textSize(): string { try { return valid(localStorage.getItem(KEY)); } catch { return '100'; } }

let sheet: CSSStyleSheet | undefined;
/** Applies the saved (or given) size. Browsers without constructed sheets keep the standard size. */
export function applyTextSize(v = textSize(), doc: Document = document): void {
  try {
    if (!sheet) { if (v === '100') return; sheet = new CSSStyleSheet(); doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet]; }
    sheet.replaceSync(v === '100' ? '' : `html { font-size: ${valid(v)}%; }`);
  } catch { /* not supported */ }
}
export function setTextSize(v: string): void {
  const s = valid(v);
  try { s === '100' ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, s); } catch { /* storage blocked: for this visit only */ }
  applyTextSize(s);
}
