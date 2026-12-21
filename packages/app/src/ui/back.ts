// U-back: the phone's Back button (or back swipe) closes the sheet, menu or side menu on top instead of leaving r0.
// Every open layer has one entry in this tab's history. The entries carry only a number: no chat, title or page name.
// All changes go through sync(), which compares the number in the current entry with the number of open layers, so
// a layer closed any other way (a button, a tap outside, a link inside it) takes its entry away again.
export interface Hist { state: unknown; pushState(s: unknown, t: string): void; go(n: number): void }
type Layer = { close: () => void; closing?: boolean };

export class BackLayers {
  private open: Layer[] = [];
  private moving = 0; // our own history.go() is on its way (its number)
  private moves = 0;
  private timer: unknown;
  private hist: Hist;
  private later: (f: () => void, ms: number) => unknown;
  private cancel: (t: any) => void;
  constructor(hist: Hist, later: (f: () => void, ms: number) => unknown = (f, ms) => setTimeout(f, ms), cancel: (t: any) => void = (t) => clearTimeout(t)) { this.hist = hist; this.later = later; this.cancel = cancel; }
  private depth(): number { const n = (this.hist.state as { r0layer?: unknown } | null)?.r0layer; return typeof n === 'number' && n > 0 ? n : 0; }
  private plan(ms = 0) { this.cancel(this.timer); this.timer = this.later(() => this.sync(), ms); }
  /** A layer is on screen now. Returns the function to call when it is gone. */
  add(close: () => void): () => void {
    const l: Layer = { close };
    this.open.push(l); this.plan();
    return () => { this.open = this.open.filter((x) => x !== l); this.plan(); };
  }
  /** After the click that caused it is over: a link in a sheet has changed the page by then, and is not undone. */
  private sync() {
    if (this.moving) return;
    const want = this.open.filter((l) => !l.closing).length, have = this.depth();
    if (have > want) { const m = (this.moving = ++this.moves); this.hist.go(want - have); this.later(() => { if (this.moving === m) { this.moving = 0; this.sync(); } }, 1000); return; }
    try { for (let n = have + 1; n <= want; n++) this.hist.pushState({ r0layer: n }, ''); } catch { /* too many entries (Safari's limit): Back leaves the page, as before */ }
  }
  /** The page moved in its history: by us, by the Back button, or by a link. */
  onPop() {
    if (this.moving) { this.moving = 0; this.plan(); return; }
    const d = this.depth(), up = this.open.filter((l) => !l.closing);
    for (const l of up.slice(d).reverse()) { l.closing = true; l.close(); }
    this.plan(50);
  }
}

let shared: BackLayers | undefined;
/** The layers of this tab (made on first use, so unit tests without a window can import the hooks). */
export function backLayers(): BackLayers {
  if (!shared) { shared = new BackLayers(history); addEventListener('popstate', () => shared!.onPop()); }
  return shared;
}
