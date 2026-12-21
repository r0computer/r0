// X3e, production, read-only (no model request): the published r0-browser.mjs in a page of another website with a strict
// CSP lists the models and checks one real enclave per provider.   usage: node tests/browser/prod-webclient.mjs
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import http from 'node:http';
const sdk = Buffer.from(await (await fetch('https://docs.r0.computer/downloads/r0-browser.mjs')).arrayBuffer());
const page = http.createServer((q, s) => {
  if (q.url === '/r0-browser.mjs') { s.setHeader('content-type', 'text/javascript'); s.end(sdk); return; }
  s.setHeader('content-type', 'text/html'); s.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; connect-src https://app.r0.computer https://sepolia.base.org"); s.end('<!doctype html><title>Another website</title>');
});
await new Promise((ok) => page.listen(0, 'localhost', ok));
const b = await chromium.launch(); const p = await b.newPage(); const errors = [];
p.on('pageerror', (e) => errors.push(String(e))); p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
await p.goto(`http://localhost:${page.address().port}/`);
const r = await p.evaluate(async () => {
  const { R0 } = await import('/r0-browser.mjs');
  const r0 = new R0({ tokens: { take: async () => { throw new Error('no credits here'); }, left: () => 0 } });
  const list = (await r0.models.list()).data, by = {};
  for (const m of list) (by[m.owned_by] ??= m.id);
  const checks = await Promise.all(Object.entries(by).map(async ([who, id]) => { const t = performance.now(); try { const v = await r0.models.verify(id); return { who, id, state: v.state, checks: v.checks.length, failed: v.checks.filter((c) => c.status === 'fail').map((c) => c.label), s: +((performance.now() - t) / 1000).toFixed(1) }; } catch (e) { return { who, id, error: e.message }; } }));
  return { models: list.length, checks };
});
console.log(JSON.stringify({ browser: browserName, ...r, errors }, null, 1));
await b.close(); page.close();
assert.ok(r.models > 0 && r.checks.length >= 1); for (const c of r.checks) assert.match(c.state ?? '', /^(verified|degraded)$/, JSON.stringify(c)); assert.deepEqual(errors, []);
