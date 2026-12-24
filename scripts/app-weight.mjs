// SA-weight: what every visitor's device downloads before the chat can be used. Starts at index.html (entry and
// preloads) plus the App chunk it imports, follows every static import, and fails the build when that code is over
// the budget or pulls in code only the unlisted screens (launch planner, launch and track cards), the zero-knowledge
// prover or the PDF reader need. Those load when their screen or a document is opened.
// Usage: node scripts/app-weight.mjs [distDir]   (default packages/app/dist)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const BUDGET_GZ_KB = 400; // 370 KB on 2026-12-24; raise only with a reason in the commit
const DENY = /^(LaunchCard|LaunchCardView|LaunchPlan|Track|launchCard|launchChain|launchSample|trackCard|trackZk|bbInlineWasm|pdf|pdf\.worker\.min|scanPdf)$/;

const dir = path.resolve(process.argv[2] ?? 'packages/app/dist');
const assets = fs.readdirSync(path.join(dir, 'assets'));
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const start = [...html.matchAll(/(?:src|href)="\/assets\/([^"]+\.js)"/g)].map((m) => m[1]);
const app = assets.filter((f) => /^App-[\w-]+\.js$/.test(f));
if (app.length !== 1 || !start.length) { console.error(`app-weight: expected one App chunk and an entry, got ${app.length} / ${start.length}`); process.exit(1); }

const seen = new Set(); const queue = [...start, ...app];
while (queue.length) {
  const f = queue.shift();
  if (seen.has(f)) continue;
  seen.add(f);
  const src = fs.readFileSync(path.join(dir, 'assets', f), 'utf8');
  // Static imports only (`from"./x.js"`, `import"./x.js"`); `import("./x.js")` loads later and is not counted.
  for (const m of src.matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([^"']+\.js)["']/g)) queue.push(m[1]);
}

const stem = (f) => f.replace(/-[\w-]{8}\.js$/, '');
let gz = 0;
const rows = [...seen].map((f) => { const b = fs.readFileSync(path.join(dir, 'assets', f)); const g = zlib.gzipSync(b, { level: 9 }).length; gz += g; return [g, f]; });
const kb = Math.round(gz / 1024);
const bad = [...seen].filter((f) => DENY.test(stem(f)));
if (bad.length) console.error(`app-weight: the chat now loads code meant for one screen only: ${bad.join(', ')} (load it with import() or lazyPage)`);
if (kb > BUDGET_GZ_KB) {
  console.error(`app-weight: first-load code is ${kb} KB gzipped, over the ${BUDGET_GZ_KB} KB budget. Largest:`);
  for (const [g, f] of rows.sort((a, b) => b[0] - a[0]).slice(0, 8)) console.error(`  ${Math.round(g / 1024)} KB ${f}`);
}
if (bad.length || kb > BUDGET_GZ_KB) process.exit(1);
console.log(`app-weight: first-load code ${kb} KB gzipped in ${seen.size} files (budget ${BUDGET_GZ_KB} KB)`);
