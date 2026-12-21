// P6d diagnostic: with CHUTES_API_KEY (read from ~/work/.secrets/provider.env, never printed), fetch one model's
// instance evidence through ChutesUpstream and print r0's full check, row by row. No message is sent.
//   node scripts/bundle-node.mjs tools/chutes-keycheck.ts dist/tools/chutes-keycheck.mjs && node dist/tools/chutes-keycheck.mjs [model substring]
import fs from 'node:fs';
import os from 'node:os';
import { ChutesUpstream, chutesListable } from '../packages/gateway/src/upstream/chutes.ts';
import { fullCheck } from '../packages/gateway/src/fullCheck.ts';
import { newNonce } from '../packages/attest/src/near.ts';

const env = Object.fromEntries(fs.readFileSync(os.homedir() + '/work/.secrets/provider.env', 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const want = process.argv[2] ?? 'Qwen3.8-27B';
let target = '';
const verify = fullCheck({ engineBlocks: () => [] });
const up = new ChutesUpstream(env.CHUTES_API_KEY, async (body, nonce, model) => {
  const v = await verify(body, nonce, model);
  if (model.includes(want)) {
    console.log(`${model}: ${v.state} listable=${chutesListable(v)}`);
    for (const c of v.checks) if (c.status !== 'pass') console.log(`[${c.status.padEnd(4)}] ${c.id} ${c.label}${c.detail ? `\n         ${String(c.detail).slice(0, 300)}` : ''}`);
    target = model;
    throw new Error('stop');
  }
  return { state: 'failed', checks: [] } as any;
});
// refresh() checks every candidate; the verify stub skips the others cheaply after their evidence fetch, so limit
// the catalog to the wanted model by wrapping fetch.
const realFetch = fetch;
(up as any).fetchImpl = async (u: any, o: any) => {
  const r = await realFetch(u, o);
  if (String(u).endsWith('/v1/models')) { const j: any = await r.json(); j.data = j.data.filter((m: any) => String(m.id).includes(want)); return new Response(JSON.stringify(j), { status: r.status }); }
  // trace: route + status, and which instance ids each side named (ids only; no keys, tokens or quotes)
  const path = new URL(String(u)).pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>');
  let ids = '';
  if (r.ok && /\/(evidence|e2e\/instances)/.test(path)) { const j: any = await r.clone().json().catch(() => ({})); ids = ' ' + (j.evidence ?? j.instances ?? []).map((x: any) => String(x.instance_id).slice(0, 8)).join(','); }
  if (!String(u).endsWith('/v1/models')) console.log('fetch', path, r.status + ids);
  if (String(u).includes('/e2e/instances/') && !r.ok) console.log('instances:', r.status, (await r.clone().text()).slice(0, 200));
  return r;
};
void newNonce;
const origReport = up.report.bind(up);
(up as any).report = async (m: string, n: string) => { const r = await origReport(m, n); if (r.status !== 200) console.log('report', m, r.status, new TextDecoder().decode(r.body).slice(0, 200)); return r; };
await up.refresh();
if (!target) console.log('no check ran for', want, '(no instance, or evidence not 200)');
