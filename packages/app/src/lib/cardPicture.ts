// LCARD v2: a launch card as a picture (PNG, 720 px wide: the 360 px card at twice the pixels), drawn on this device.
// A picture cannot be checked; it says so on itself and names the link to check. Colours come from the theme tokens.
import type { Opened } from '../../../attest/src/launchCard.ts';
import { FIELD_LABEL, showVal, NOTHING_PROMISED } from '../../../attest/src/launchCard.ts';

const W = 720, PAD = 32;
/** The colours of the current theme from tokens.css. */
function colours() {
  const cs = getComputedStyle(document.documentElement), v = (k: string) => cs.getPropertyValue(k).trim();
  return { bg: v('--bg'), fg: v('--fg'), mut: v('--mut'), line: v('--line-strong'), accent: v('--accent'), warn: v('--warn') };
}
let C = colours();

function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const w of text.split(/\s+/)) {
    const t = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(t).width <= max || !cur) cur = t;
    else { out.push(cur); cur = w; }
  }
  if (cur) out.push(cur);
  return out;
}

/** The card's words in reading order, each with its style. */
function blocks(o: Opened, link?: string) {
  const day = (iso: string) => iso.slice(0, 16).replace('T', ' ') + ' UTC';
  const b: { t: string; size: number; color: string; bold?: boolean; gap?: number; rule?: boolean }[] = [];
  const n = o.plan.name.chosen;
  b.push({ t: `${n.name}  $${n.ticker}`, size: 34, color: C.fg, bold: true });
  b.push({ t: o.plan.about.chosen, size: 24, color: C.fg, gap: 8 });
  b.push({ t: `Planned ${day(o.lockedAt)} with ${o.model}. Time recorded on Base.`, size: 20, color: C.mut, gap: 8 });
  for (const r of o.rows) {
    b.push({ t: FIELD_LABEL[r.field], size: 20, color: C.mut, gap: 18, rule: true });
    if (r.ai !== undefined && r.kept) b.push({ t: `AI suggested, creator kept: ${showVal(r.field, r.chosen as never)}`, size: 22, color: C.fg });
    else if (r.ai !== undefined) { b.push({ t: `AI suggested: ${showVal(r.field, r.ai as never)}`, size: 22, color: C.fg }); b.push({ t: `Creator chose: ${showVal(r.field, r.chosen as never)}`, size: 22, color: C.fg }); }
    else b.push({ t: `Creator wrote: ${showVal(r.field, r.chosen as never)}`, size: 22, color: C.fg });
    if (r.warn && r.ignored) b.push({ t: `AI warned: ${r.warn} The creator kept this.`, size: 21, color: C.warn });
  }
  b.push({ t: `Told buyers: ${o.plan.promises === NOTHING_PROMISED ? 'nothing promised' : o.plan.promises}`, size: 21, color: C.fg, gap: 18, rule: true });
  b.push({ t: 'Shows whether a plan was kept, not whether the token is good. No score, no price, no advice.', size: 19, color: C.mut, gap: 18 });
  b.push({ t: link ? 'A picture cannot be checked. Check the card at its link (r0 launch card).' : 'A picture cannot be checked. Ask the creator for the card link.', size: 19, color: C.accent, gap: 8 });
  return b;
}

export async function cardPicture(o: Opened, link?: string): Promise<Blob> {
  C = colours();
  const measure = document.createElement('canvas').getContext('2d')!;
  const font = (size: number, bold?: boolean) => `${bold ? '600 ' : ''}${size}px "IBM Plex Sans", system-ui, sans-serif`;
  const bs = blocks(o, link);
  const laid = bs.map((x) => { measure.font = font(x.size, x.bold); return { ...x, lines: wrap(measure, x.t, W - 2 * PAD) }; });
  const H = PAD * 2 + laid.reduce((h, x) => h + (x.gap ?? 4) + x.lines.length * Math.round(x.size * 1.35), 0);
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = C.line; ctx.lineWidth = 2; ctx.strokeRect(1, 1, W - 2, H - 2);
  let y = PAD;
  for (const x of laid) {
    y += x.gap ?? 4;
    if (x.rule) { ctx.fillStyle = C.line; ctx.fillRect(PAD, y - 8, W - 2 * PAD, 1); }
    ctx.font = font(x.size, x.bold); ctx.fillStyle = x.color; ctx.textBaseline = 'top';
    for (const l of x.lines) { ctx.fillText(l, PAD, y); y += Math.round(x.size * 1.35); }
  }
  return await new Promise<Blob>((ok, no) => cv.toBlob((b) => (b ? ok(b) : no(new Error('the browser made no picture'))), 'image/png'));
}
