// Shared accessibility + layout audit for browser tests (moved out of a11y.mjs on 2026-12-23, so screens that need
// their own mock node or stack, such as the wallet checks, the stock chip and the Shielded trial, are audited too).
// audit(p, where, problems): accessible names, html lang, one h1, labelled modal dialogs, unique ids, no positive
// tabindex, img alt, no horizontal overflow, controls of 24 px or spaced (WCAG 2.5.8). focusStaysIn(p, where, sel, problems): Tab 25 times, focus stays inside.
// auditOrThrow: the same, failing at once (for tests that use assert).
export async function audit(p, where, problems) {
  const r = await p.evaluate(async () => {
    const out = [];
    // Colours are read after running transitions end (a button changing from outline to filled reads black on black
    // half way). Endless animations (spinners) are not waited for; at most 1 s.
    const ending = document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}));
    await Promise.race([Promise.all(ending), new Promise((r) => setTimeout(r, 1000))]);
    const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) && getComputedStyle(el).visibility !== 'hidden';
    const name = (el) => {
      if (el.getAttribute('aria-label')) return el.getAttribute('aria-label');
      const lb = el.getAttribute('aria-labelledby'); if (lb) return lb.split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
      if (el.id) { const l = document.querySelector(`label[for="${el.id}"]`); if (l) return l.textContent; }
      const wrap = el.closest('label'); if (wrap && wrap !== el && wrap.textContent.trim()) return wrap.textContent;
      if (wrap && wrap.getAttribute('aria-label')) return wrap.getAttribute('aria-label');
      return (el.innerText || el.textContent || '').trim() || el.getAttribute('title') || el.getAttribute('placeholder') || '';
    };
    for (const el of document.querySelectorAll('button, a[href], input:not([type=hidden]), textarea, select, [role=option], [role=row], [role=button]')) {
      if (!visible(el) && !(el.tagName === 'INPUT' && el.type === 'file')) continue;
      if (!name(el).trim()) out.push(`no accessible name: <${el.tagName.toLowerCase()} class="${el.className}">`);
    }
    if (!document.documentElement.lang) out.push('html has no lang');
    const h1 = [...document.querySelectorAll('h1')].filter((x) => !x.closest('[hidden]')); // the chat waits, hidden, behind an info page
    if (h1.length !== 1) out.push(`expected one h1, found ${h1.length}`);
    for (const d of document.querySelectorAll('[role=dialog]')) {
      if (d.getAttribute('aria-modal') !== 'true') out.push('dialog without aria-modal');
      if (!d.getAttribute('aria-label') && !d.getAttribute('aria-labelledby')) out.push('dialog without label');
    }
    const ids = [...document.querySelectorAll('[id]')].map((e) => e.id); const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
    if (dup.length) out.push('duplicate ids: ' + [...new Set(dup)].join(','));
    if (document.querySelector('[tabindex]:not([tabindex="0"]):not([tabindex="-1"])')) out.push('positive tabindex');
    for (const img of document.querySelectorAll('img')) if (!img.hasAttribute('alt')) out.push('img without alt');
    // U-fieldbase: no field may show the browser's own look (grey box, system font). Allowed backgrounds are the
    // tokens --bg, --surface, --surface-2, --accent-dim, or transparent (a field inside its own styled box).
    // APP-look: fields sit on the new surfaces (box #111111, sheet #151515, tiles #1b1b1b / #212121)
    const okBg = new Set(['rgba(0, 0, 0, 0)', 'rgb(0, 0, 0)', 'rgb(10, 10, 10)', 'rgb(18, 18, 18)', 'rgb(18, 48, 31)', 'rgb(17, 17, 17)', 'rgb(21, 21, 21)', 'rgb(27, 27, 27)', 'rgb(33, 33, 33)']);
    for (const el of document.querySelectorAll('input, textarea, select')) {
      if (!visible(el) || ['checkbox', 'radio', 'range', 'file', 'color', 'hidden'].includes(el.type)) continue;
      const s = getComputedStyle(el), what = `<${el.tagName.toLowerCase()} ${el.getAttribute('aria-label') || el.id || el.className}>`;
      if (!okBg.has(s.backgroundColor)) out.push(`field with the browser's look (background ${s.backgroundColor}): ${what}`);
      if (!/IBM Plex/.test(s.fontFamily)) out.push(`field without the r0 font (${s.fontFamily.split(',')[0]}): ${what}`);
    }
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`horizontal overflow ${document.documentElement.scrollWidth} > ${innerWidth}`);
    // NIGHT-46a: the message list (and any box that scrolls up and down) hides sideways overflow from the check above:
    // a long word (a wallet address in an example question) made the empty state wider than a 390 px phone at 200% text
    // and cut every example at the right edge, while the page itself never scrolled sideways.
    for (const el of document.querySelectorAll('*')) {
      const s = getComputedStyle(el);
      if (!['auto', 'scroll'].includes(s.overflowY) || !visible(el) || el.closest('.drawer:not(.open)')) continue;
      if (!(el.matches('.msgs') || el.scrollHeight > el.clientHeight + 1)) continue; // only boxes that scroll up and down
      if (el.scrollWidth > el.clientWidth + 1) out.push(`sideways overflow inside <${el.tagName.toLowerCase()} class="${el.className}"> ${el.scrollWidth} > ${el.clientWidth}`);
    }
    // NIGHT-1p: WCAG 2.2 target size (2.5.8). Every control on screen is at least 24 x 24 px, or a 24 px circle on its
    // centre touches no other control (a thumb cannot hit the neighbour). Links and tappable words inside running text are exempt, as are
    // check boxes and radio buttons inside a label that is big enough itself.
    {
      const onScreen = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[inert],[aria-hidden="true"]'); };
      const all = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=option], [role=switch], [role=menuitem], [role=menuitemradio], [role=checkbox]')].filter(onScreen)
        .filter((el) => !(el.tagName === 'INPUT' && ['checkbox', 'radio'].includes(el.type) && (el.closest('label')?.getBoundingClientRect().height ?? 0) >= 24));
      // Only what a finger reaches: the control (or its label) is on top at some point of it (not under an open
      // sheet), and not a 1 px input that only screen readers use.
      const onTop = (el, r) => [[0.5, 0.5], [0.2, 0.5], [0.8, 0.5]].some(([fx, fy]) => { const h = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy); return !!h && (el.contains(h) || h.contains(el) || (h.closest('label') && h.closest('label') === el.closest('label'))); });
      const rs = all.map((el) => ({ el, r: el.getBoundingClientRect() })).filter(({ el, r }) => r.width > 2 && r.height > 2 && onTop(el, r));
      for (const { el, r } of rs) {
        if (r.width >= 23.5 && r.height >= 23.5) continue;
        if (el.tagName === 'A' && getComputedStyle(el).display === 'inline' && (el.parentElement?.textContent.trim().length ?? 0) > el.textContent.trim().length + 20) continue;
        // REVIEW-E: a tappable word of the Shielded preview's sentence (.sh-word) is a target in a sentence (WCAG 2.5.8 'inline')
        if (el.classList.contains('sh-word') && (el.parentElement?.textContent.trim().length ?? 0) > el.textContent.trim().length + 20) continue;
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const near = rs.find(({ el: o, r: q }) => o !== el && !o.contains(el) && !el.contains(o) && Math.hypot(Math.max(q.left - cx, 0, cx - q.right), Math.max(q.top - cy, 0, cy - q.bottom)) < 12);
        if (near) out.push(`control smaller than 24 px and too close to another (${Math.round(r.width)}x${Math.round(r.height)}): <${el.tagName.toLowerCase()} class="${el.className}"> ${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)} / ${(near.el.getAttribute('aria-label') || near.el.textContent || '').trim().slice(0, 30)}`);
      }
    }
    // U-contrast: every visible text (and placeholder) meets WCAG AA against what is really behind it: 4.5:1, or 3:1
    // for large text (24px, or 18.66px bold). Element opacity and see-through backgrounds are blended in; disabled
    // controls are exempt (as in WCAG). Each colour pair is reported once, with the first text that has it.
    const rgba = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const v = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [v[0], v[1], v[2], v[3] ?? 1]; };
    const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
    const lum = (c) => { const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const behind = (el) => { // backgrounds from the element up to the page, blended; opacity of every ancestor
      const layers = []; let op = 1;
      for (let e = el; e; e = e.parentElement) {
        const s = getComputedStyle(e); op *= Number(s.opacity);
        if (s.backgroundImage !== 'none' && !/^url\(.*\.svg/.test(s.backgroundImage)) return null; // cannot judge
        const c = rgba(s.backgroundColor); if (c && c[3] > 0) layers.push(c);
        if (c && c[3] >= 1) break;
      }
      let bg = [0, 0, 0, 1]; for (const l of layers.reverse()) bg = over(l, bg);
      return { bg, op };
    };
    const seen = new Set();
    const check = (el, color, size, weight, text) => {
      const b = behind(el); if (!b || b.op === 0) return; // opacity 0: not shown (closed answers, hover-only anchors)
      const fg = rgba(color); if (!fg) return;
      const r = ratio(over([fg[0], fg[1], fg[2], fg[3] * b.op], b.bg), b.bg);
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      const need = large ? 3 : 4.5;
      if (r + 0.005 >= need) return;
      const key = `${color}|${b.bg}|${b.op}`; if (seen.has(key)) return; seen.add(key);
      out.push(`low contrast ${r.toFixed(2)}:1 (needs ${need}) "${text.trim().slice(0, 40)}" ${color} on rgb(${b.bg.slice(0, 3).map(Math.round)})${b.op < 1 ? ` opacity ${+b.op.toFixed(2)}` : ''} <${el.tagName.toLowerCase()} class="${el.className}">`);
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement; if (!el || !n.textContent.trim() || !visible(el)) continue;
      if (el.closest('[aria-hidden="true"], [hidden], :disabled, [aria-disabled="true"], svg, option')) continue;
      const rect = el.getBoundingClientRect(); if (rect.width <= 1 || rect.height <= 1) continue; // screen-reader-only text
      const s = getComputedStyle(el);
      check(el, s.color, parseFloat(s.fontSize), Number(s.fontWeight), n.textContent);
    }
    for (const el of document.querySelectorAll('input[placeholder], textarea[placeholder]')) {
      if (!visible(el) || el.disabled || el.value || !el.placeholder.trim()) continue;
      const s = getComputedStyle(el, '::placeholder');
      check(el, s.color, parseFloat(s.fontSize), Number(s.fontWeight), `placeholder: ${el.placeholder}`);
    }
    return out;
  });
  for (const x of r) problems.push(`${where}: ${x}`);
}

export async function focusStaysIn(p, where, sel, problems) {
  for (let i = 0; i < 25; i++) await p.keyboard.press('Tab');
  const inside = await p.evaluate((s) => !!document.activeElement?.closest(s), sel);
  if (!inside) problems.push(`${where}: focus escaped ${sel}`);
}

export async function auditOrThrow(p, where, { dialog } = {}) {
  const problems = [];
  await audit(p, where, problems);
  if (dialog) await focusStaysIn(p, where, dialog, problems);
  if (problems.length) throw new Error('accessibility: ' + problems.join('; '));
}
