// U-longchat: an answer arrives word by word, often many words in one network piece. Drawing the chat for every word
// kept the page busy without a break, so a tap or a key press waited until the answer was done. The first change is
// drawn at once, later ones together at most every `ms`; between two draws the browser can react to the user.
export function paced(draw: () => void, ms = 50) {
  let timer: ReturnType<typeof setTimeout> | undefined, again = false;
  const tick = () => { timer = undefined; if (!again) return; again = false; timer = setTimeout(tick, ms); draw(); };
  return {
    /** Something changed: draw now, or with the next draw. */
    changed() { if (timer) { again = true; return; } timer = setTimeout(tick, ms); draw(); },
    /** Nothing is drawn after this (the caller draws the final state itself). */
    stop() { clearTimeout(timer); timer = undefined; again = false; },
  };
}
