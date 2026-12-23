// U-share: draws packages/app/public/og.png, the preview image chat apps and X show for any app.r0.computer link.
// It holds no chat content: a shared answer travels after the #, which no server (and no preview bot) ever receives.
// Run: node tools/og-image.mjs   (needs Playwright's Chromium, as the browser tests do)
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
const font = (f) => 'data:font/woff2;base64,' + fs.readFileSync(path.join(root, 'packages/app/public/fonts', f)).toString('base64');
const mark = fs.readFileSync(path.join(root, 'packages/app/public/icons/icon.svg'), 'utf8');
const html = `<!doctype html><html><head><style>
@font-face { font-family: P; font-weight: 400; src: url(${font('plex-sans-400.woff2')}); }
@font-face { font-family: P; font-weight: 600; src: url(${font('plex-sans-600.woff2')}); }
@font-face { font-family: M; src: url(${font('plex-mono-400.woff2')}); }
html, body { margin: 0; background: #000; }
.c { width: 1200px; height: 630px; box-sizing: border-box; padding: 80px 88px; display: flex; flex-direction: column; justify-content: space-between; color: #e6e6e6; font-family: P; border: 1px solid #232323; }
.top { display: flex; align-items: center; gap: 22px; font: 600 44px P; color: #fff; }
.top svg { width: 72px; height: 72px; }
h1 { font: 600 76px/1.1 P; color: #fff; margin: 0; letter-spacing: -0.5px; }
p { font: 400 34px/1.35 P; color: #8c8c8c; margin: 22px 0 0; max-width: 960px; }
.row { display: flex; gap: 18px; font: 400 26px M; color: #e6e6e6; }
.row span { border: 1px solid #2fae6a; border-radius: 6px; padding: 10px 18px; }
.row span::before { content: ''; display: inline-block; width: 12px; height: 12px; border-radius: 50%; background: #2fae6a; margin-right: 12px; vertical-align: 2px; }
</style></head><body><div class="c">
<div class="top">${mark}<span>r0</span></div>
<div><h1>AI answers checked<br>in hardware, on your device</h1><p>Open models in sealed enclaves. Every answer has a receipt anyone can check, shared links included.</p></div>
<div class="row"><span>receipt</span><span>enclave signature</span><span>anchored on Base</span></div>
</div></body></html>`;
const b = await chromium.launch();
const pg = await b.newPage({ viewport: { width: 1200, height: 630 } });
await pg.setContent(html);
await pg.evaluate(() => document.fonts.ready);
await pg.screenshot({ path: path.join(root, 'packages/app/public/og.png') });
await b.close();
console.log('wrote packages/app/public/og.png');
