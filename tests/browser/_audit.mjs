// Shared accessibility + layout audit for browser tests (moved out of a11y.mjs on 2026-12-23, so screens that need
// their own mock node or stack, such as the wallet checks, the stock chip and the Shielded trial, are audited too).
// audit(p, where, problems): accessible names, html lang, one h1, labelled modal dialogs, unique ids, no positive
// tabindex, img alt, no horizontal overflow. focusStaysIn(p, where, sel, problems): Tab 25 times, focus stays inside.
// auditOrThrow: the same, failing at once (for tests that use assert).
export async function audit(p, where, problems) {
  const r = await p.evaluate(() => {
    const out = [];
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
    const okBg = new Set(['rgba(0, 0, 0, 0)', 'rgb(0, 0, 0)', 'rgb(10, 10, 10)', 'rgb(18, 18, 18)', 'rgb(18, 48, 31)']);
    for (const el of document.querySelectorAll('input, textarea, select')) {
      if (!visible(el) || ['checkbox', 'radio', 'range', 'file', 'color', 'hidden'].includes(el.type)) continue;
      const s = getComputedStyle(el), what = `<${el.tagName.toLowerCase()} ${el.getAttribute('aria-label') || el.id || el.className}>`;
      if (!okBg.has(s.backgroundColor)) out.push(`field with the browser's look (background ${s.backgroundColor}): ${what}`);
      if (!/IBM Plex/.test(s.fontFamily)) out.push(`field without the r0 font (${s.fontFamily.split(',')[0]}): ${what}`);
    }
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`horizontal overflow ${document.documentElement.scrollWidth} > ${innerWidth}`);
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
