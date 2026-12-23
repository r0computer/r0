// U-tokenworker on production: the token worker starts under the live headers and CSP and blinds 3 requests against
// the live issuer key. Everything stays in the page: nothing is sent, nothing is spent.
//   [R0_BROWSER=webkit R0_DEVICE=iphone] node tests/browser/prod-tokenworker.mjs
import { chromium, browserName } from './_browser.mjs';
const b = await chromium.launch(); const p = await (await b.newContext()).newPage();
await p.goto('https://app.r0.computer/', { waitUntil: 'domcontentloaded' });
const r = await p.evaluate(async () => {
  const files = await (await fetch('/asset-manifest.json')).json();
  const w = new Worker(files.find((f) => f.includes('tokenWorker-')), { type: 'module' });
  const cfg = await (await fetch('/api/config')).json();
  const key = cfg.issuerKey ?? cfg.credits?.issuerKey;
  const pk = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  return await new Promise((ok) => {
    const t = setTimeout(() => ok({ err: 'timeout' }), 30000);
    w.onerror = (e) => ok({ err: String(e.message) });
    w.onmessage = (e) => { if (e.data.ready) { w.postMessage({ id: 1, op: 'prepare', pk, n: 3 }); return; } if (e.data.id === 1 && 'ok' in e.data) { clearTimeout(t); ok({ ok: e.data.ok, n: e.data.value?.length, reqBytes: e.data.value?.[0]?.request?.length, error: e.data.error }); } };
  });
});
console.log(browserName, JSON.stringify(r)); await b.close();
