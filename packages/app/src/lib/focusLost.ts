/** NIGHT-49a: true when nothing on the page holds the focus any more, usually because the element that had it was
 *  removed (the Stop button when an answer ends, the set-up screen once the device is ready). Screen readers and
 *  keyboards then start again from the top of the page, so the app moves the focus somewhere useful; it never takes
 *  the focus from an element that still has it. */
export function focusLost(doc: Pick<Document, 'activeElement' | 'body'> = document): boolean {
  const a = doc.activeElement;
  // NIGHT-49b: a button that was disabled while it had the focus (Buy, Send while the wallet is asked) loses it too,
  // although some browsers still report it as the active element until the next frame.
  return !a || a === doc.body || !a.isConnected || (a as HTMLButtonElement).disabled === true;
}

/** NIGHT-49b: inside an open sheet, when the element that had the focus is disabled or removed, put the focus on the
 *  sheet's heading (screen readers then stay in the sheet and hear its name) instead of the page behind it. Returns
 *  the function that stops watching. */
export function keepFocusIn(sheet: HTMLElement, target: () => HTMLElement | null | undefined): () => void {
  let had = false;
  const onIn = () => { had = true; };
  sheet.addEventListener('focusin', onIn);
  let queued = false;
  const check = () => {
    queued = false;
    if (!had || !sheet.isConnected || !focusLost()) return;
    const a = document.activeElement;
    if (a && a !== document.body && a.isConnected && !sheet.contains(a)) return; // the focus went elsewhere on purpose
    target()?.focus({ preventScroll: true });
  };
  const mo = new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(() => setTimeout(check, 0)); } });
  mo.observe(sheet, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled'] });
  return () => { mo.disconnect(); sheet.removeEventListener('focusin', onIn); };
}
