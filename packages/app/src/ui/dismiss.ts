// U-dismiss: one way to close every sheet, popover and picker: tap or click outside, swipe down on phones (swipe left
// for the side menu), Escape, and a visible close button. Closing never changes a selection.
// Outside taps use pointerdown: iOS Safari sends no mousedown for a tap on an element without a click handler (a page
// background, a scrim), which is why the model picker could not be closed by tapping outside it on an iPhone.
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import type { RefObject } from 'preact';
import { backLayers } from './back.ts';

export const PHONE = '(max-width: 760px), (max-width: 960px) and (max-height: 480px) and (pointer: coarse)'; // the second: held sideways
export const isPhone = () => typeof matchMedia === 'function' && matchMedia(PHONE).matches;

/** Calls onClose on a pointer press outside every element `inside` accepts, while `active`. */
export function useOutsidePress(active: boolean, inside: (t: Element) => boolean, onClose: () => void) {
  const cb = useRef(onClose); cb.current = onClose;
  const ins = useRef(inside); ins.current = inside;
  // Layout effect: registered before the browser paints the popover, so even a very quick tap outside closes it.
  useLayoutEffect(() => {
    if (!active) return;
    const f = (e: PointerEvent) => { const t = e.target as Element | null; if (t && t.isConnected && !ins.current(t)) cb.current(); };
    addEventListener('pointerdown', f, true);
    return () => removeEventListener('pointerdown', f, true);
  }, [active]);
}

/** U-back: while `active`, the Back button calls onClose instead of leaving the page. */
export function useBackClose(active: boolean, onClose: () => void) {
  const cb = useRef(onClose); cb.current = onClose;
  useLayoutEffect(() => (active ? backLayers().add(() => cb.current()) : undefined), [active]);
}

/** How far a drag must go (px) or how fast (px/ms) to count as a swipe that closes. */
export const SWIPE_DIST = 70, SWIPE_SPEED = 0.5;

/** Pure decision, for tests: does this drag close the sheet? */
export function swipeCloses(d: number, ms: number, dist = SWIPE_DIST, speed = SWIPE_SPEED): boolean {
  return d >= dist || (d >= 24 && d / Math.max(1, ms) >= speed);
}

/** Swipe to close on touch screens: the element follows the finger along the axis ('down' for bottom sheets, 'left'
 *  for the side menu) and closes past the threshold, else springs back. A drag that starts inside a scrolled list only
 *  counts once that list is at its top, so scrolling a long list never closes it. */
export function useSwipeClose(ref: RefObject<HTMLElement | null>, active: boolean, onClose: () => void, dir: 'down' | 'left' = 'down') {
  const cb = useRef(onClose); cb.current = onClose;
  useBackClose(active, onClose); // everything that swipes away also closes with Back
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    let x0 = 0, y0 = 0, t0 = 0, d = 0, on = false, decided = false;
    const scrolledAbove = (t: EventTarget | null) => {
      for (let n = t as HTMLElement | null; n && n !== el.parentElement; n = n.parentElement) if (n.scrollTop > 0) return true;
      return false;
    };
    const start = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = performance.now(); d = 0; decided = false;
      on = dir === 'left' || !scrolledAbove(e.target);
    };
    const move = (e: TouchEvent) => {
      if (!on) return;
      const dx = e.touches[0].clientX - x0, dy = e.touches[0].clientY - y0;
      if (!decided) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        decided = true;
        // only a drag along the closing axis, in the closing direction, moves the sheet
        on = dir === 'down' ? dy > 0 && Math.abs(dy) > Math.abs(dx) : dx < 0 && Math.abs(dx) > Math.abs(dy);
        if (!on) return;
        el.style.transition = 'none';
      }
      d = Math.max(0, dir === 'down' ? dy : -dx);
      el.style.transform = dir === 'down' ? `translateY(${d}px)` : `translateX(${-d}px)`;
      if (e.cancelable) e.preventDefault();
    };
    const end = () => {
      if (!on || !decided) { on = false; return; }
      on = false;
      el.style.transition = '';
      el.style.transform = '';
      if (swipeCloses(d, performance.now() - t0)) cb.current();
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
    return () => {
      el.removeEventListener('touchstart', start); el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end); el.removeEventListener('touchcancel', end);
      el.style.transform = ''; el.style.transition = '';
    };
  }, [active, dir]);
}
