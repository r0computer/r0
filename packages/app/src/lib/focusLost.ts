/** NIGHT-49a: true when nothing on the page holds the focus any more, usually because the element that had it was
 *  removed (the Stop button when an answer ends, the set-up screen once the device is ready). Screen readers and
 *  keyboards then start again from the top of the page, so the app moves the focus somewhere useful; it never takes
 *  the focus from an element that still has it. */
export function focusLost(doc: Pick<Document, 'activeElement' | 'body'> = document): boolean {
  const a = doc.activeElement;
  return !a || a === doc.body || !a.isConnected;
}
