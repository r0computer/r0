// SVAG-in: the hidden entry app.r0.computer/#/svag, small enough to load with the first page (lib/svag.ts is not).
export const SVAG_ON = 'r0-svag-on'; // r0- prefix: a panic wipe removes it
export const svagOn = () => { try { return localStorage.getItem(SVAG_ON) === '1'; } catch { return false; } };
export const setSvagOn = (on: boolean) => { try { on ? localStorage.setItem(SVAG_ON, '1') : localStorage.removeItem(SVAG_ON); } catch { /* storage blocked */ } };

/** The three questions the hidden entry offers. */
export const SVAG_EXAMPLES = [
  'How much has 0x796EfFE3AF0730F948aEB5e94552A31ded390FD7 earned from SVAG?',
  'Who launched $SVAG and where do its fees go?',
  'What have the tokens of @mksvibe earned on SVAG?',
];

const FRESH = 'r0-svag-fresh'; // sessionStorage: the next chat this tab opens shows the three examples
/** app.r0.computer/#/svag: switches the chip on for this device, marks the next new chat for the examples and takes the
 *  link out of the address bar. True when it did (a tab that was already open reloads). */
export function takeSvagLink(): boolean {
  if (location.hash !== '#/svag') return false;
  setSvagOn(true);
  try { sessionStorage.setItem(FRESH, '1'); } catch { /* */ }
  history.replaceState(null, '', location.pathname + location.search + '#/');
  return true;
}
/** Once per link: true for the first chat the app shows after #/svag. */
export function takeSvagFresh(): boolean {
  try { const v = sessionStorage.getItem(FRESH) === '1'; sessionStorage.removeItem(FRESH); return v && svagOn(); } catch { return false; }
}
