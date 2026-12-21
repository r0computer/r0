// X3-home: the home page of api.r0.computer. No framework, no third-party code; it asks only its own origin.
import { readStatus } from './status.ts';

const live = document.getElementById('live')!, text = document.getElementById('live-text')!;
let at = 0, asking = false;
async function check() {
  if (asking) return;
  asking = true;
  const s = await readStatus((u, o) => fetch(u, o));
  asking = false; at = Date.now();
  live.className = `live ${s.up ? 'on' : 'off'}`;
  if (text.textContent !== s.text) text.textContent = s.text; // a screen reader hears only a change
}
void check();
// Asked again once a minute, only while somebody looks at the page.
const again = () => { if (!document.hidden && Date.now() - at > 55_000) void check(); };
setInterval(again, 60_000);
document.addEventListener('visibilitychange', again);

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-copy]')) {
  const from = document.getElementById(b.dataset.copy!)!; let timer = 0;
  b.hidden = false;
  b.addEventListener('click', async () => {
    let done = 'Copied';
    try { await navigator.clipboard.writeText(from.textContent!); }
    catch { getSelection()?.selectAllChildren(from); done = 'Selected'; } // no clipboard here: the text is marked, ready to copy
    b.textContent = done; clearTimeout(timer);
    timer = window.setTimeout(() => { b.textContent = 'Copy'; }, 2000);
  });
}
