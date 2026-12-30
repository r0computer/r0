// Item 123: the app refuses to run inside a frame. Another origin frames it: the frame shows the notice and a link,
// never the vault screen, and makes no API request, opens no vault database and registers no service worker. The
// same URL at the top level starts normally. Usage: node tests/browser/frame.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
import http from 'node:http';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-frame';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1100, height: 700 } });
let srv;
const fail = async (m) => { console.log('FAIL', m); await b.close(); srv?.close(); process.exit(1); };
// The framing page is served by the test itself on another port (another origin) of this machine. A page answered by
// a Playwright route counts as public, and Chromium blocks a public page from framing a loopback address.
const page = `<!doctype html><body style="margin:0;background:#333"><p style="color:#fff;font:14px sans-serif;margin:8px">A page on another site</p><iframe src="${url}" style="width:900px;height:500px;border:0"></iframe></body>`;
srv = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page); });
await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
const framer = `http://localhost:${srv.address().port}/`;
const p = await ctx.newPage();
const api = [];
p.on('request', (r) => { if (r.frame() !== p.mainFrame() && /\/api\//.test(r.url())) api.push(r.url()); });
await p.goto(framer);
const f = p.frames().find((x) => x !== p.mainFrame());
if (!f) await fail('no frame');
await f.getByText('r0 does not run inside another page').waitFor({ timeout: 20000 });
await p.waitForTimeout(1500);
if (await f.getByText(/Start without a lock|Skip intro/).count()) await fail('the vault or onboarding screen showed inside the frame');
const link = f.getByRole('link');
if ((await link.getAttribute('href')) !== new URL(url).origin + '/' || (await link.getAttribute('target')) !== '_blank') await fail('wrong link');
if (api.length) await fail('API requests from the frame: ' + api.join(', '));
const inside = await f.evaluate(async () => ({ dbs: (await indexedDB.databases()).map((d) => d.name), sw: (await navigator.serviceWorker?.getRegistrations?.() ?? []).length }));
if (inside.dbs.includes('r0-vault')) await fail('vault database created in the frame');
if (inside.sw) await fail('service worker registered in the frame');
await p.screenshot({ path: `${out}/framed.png` });
// top level: starts as usual
const t = await ctx.newPage();
await t.goto(url);
await t.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 });
if (await t.getByText('r0 does not run inside another page').count()) await fail('notice at the top level');
console.log('frame: ok (notice in the frame, no API request, no vault, no worker; top level starts)');
await b.close();
srv.close();
