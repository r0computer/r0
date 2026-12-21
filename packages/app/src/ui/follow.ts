// U-follow: the message list follows an answer while it is written, and stops as soon as the reader scrolls up.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

export const AT_END_PX = 24;
type Pos = { top: number; height: number; view: number };
export const atEnd = (p: Pos) => p.height - p.view - p.top <= AT_END_PX;
/** Whether to keep following after a scroll event: at the end yes; moved up no; moved down but not to the end: as before. */
export function followAfterScroll(before: boolean, lastTop: number, p: Pos): boolean {
  if (atEnd(p)) return true;
  return p.top < lastTop ? false : before;
}

/** `content` changes whenever the list may have grown; `key` changes when another chat is shown (starts at its end). */
export function useFollow(content: unknown, key: string) {
  const ref = useRef<HTMLElement>(null);
  const on = useRef(true);
  const lastTop = useRef(0);
  const [away, setAway] = useState(false);
  const pos = (e: HTMLElement): Pos => ({ top: e.scrollTop, height: e.scrollHeight, view: e.clientHeight });
  const hidden = useRef(false);
  const settle = () => {
    const e = ref.current;
    if (!e) return;
    if (!e.clientHeight) { hidden.current = true; return; } // behind an info page (U-pagekeep)
    if (hidden.current) { hidden.current = false; if (!on.current) e.scrollTop = lastTop.current; } // back where the reader was
    if (on.current) { e.scrollTop = e.scrollHeight; lastTop.current = e.scrollTop; }
    setAway(!atEnd(pos(e)));
  };
  const toEnd = () => { on.current = true; settle(); };
  useLayoutEffect(() => { on.current = true; }, [key]);
  useLayoutEffect(settle, [content, key]);
  useEffect(() => { // the box below grows (long draft, notices, on-screen keyboard): the list shrinks, its end stays in view
    if (!ref.current || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(settle);
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  const onScroll = () => {
    const e = ref.current!;
    if (!e.clientHeight || hidden.current) return;
    on.current = followAfterScroll(on.current, lastTop.current, pos(e));
    lastTop.current = e.scrollTop;
    setAway(!atEnd(pos(e)));
  };
  /** Shows another place of the list and stays there. */
  const toPlace = (top: number) => { const e = ref.current; if (!e) return; on.current = false; e.scrollTop = top; lastTop.current = e.scrollTop; setAway(!atEnd(pos(e))); };
  return { ref, onScroll, toEnd, toPlace, away };
}
