// U-favicon: renders the 192 px launcher icon and the maskable 512 px icon from the site icons (run once by hand).
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
const [,, out] = process.argv;
const fav = readFileSync('/var/www/r0-research/assets/favicon.svg', 'utf8');
const mark = readFileSync('/var/www/r0-research/assets/mark.svg', 'utf8').replace(/width="351" height="344"/, '');
const b = await chromium.launch(); const p = await b.newPage();
async function shot(html, size, file) {
  await p.setViewportSize({ width: size, height: size });
  await p.setContent(`<html><body style="margin:0;background:transparent">${html}</body></html>`);
  await p.screenshot({ path: `${out}/${file}`, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}
await shot(fav.replace('<svg ', '<svg width="192" height="192" style="display:block" '), 192, 'icon-192.png');
// maskable: full-bleed square, mark within the central 60% (safe zone is the 80% circle)
const m = mark.replace('<svg ', '<svg style="position:absolute;left:20%;top:20.3%;width:60%;height:60%" ');
await shot(`<div style="position:relative;width:512px;height:512px;background:#0e0f11">${m}</div>`, 512, 'icon-maskable-512.png');
await b.close();
