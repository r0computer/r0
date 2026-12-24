// U-favicon: the r0 mark (same drawing as the site's mark.svg, inline so it needs no request and follows the text
// colour) next to "r0" in the app's sans font. Used wherever the app shows its name.
import { MARK_PATH, MARK_VIEWBOX } from './markPath.ts';
export { MARK_PATH, MARK_VIEWBOX };

export function Mark({ size = 24 }: { size?: number }) {
  return <svg class="mark" width={size} height={size} viewBox={MARK_VIEWBOX} aria-hidden="true" focusable="false"><path fill="currentColor" d={MARK_PATH} /></svg>;
}

/** The mark and the name. `as` picks the element so a page heading stays a heading for screen readers. */
export function Brand({ size = 24, as = 'span', class: c = '', tabIndex }: { size?: number; as?: 'span' | 'h1' | 'b'; class?: string; tabIndex?: number }) {
  const T = as as any;
  return <T class={`brand ${c}`.trim()} tabIndex={tabIndex}><Mark size={size} />r0</T>;
}
