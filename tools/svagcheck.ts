// SVAG-in: live check of the answers people get. Operator grant only. For each question: match it as the app does
// (matchSvag on SVAG's live list), fetch the record from svagbot.com the way r0's server does (same trim), attach it as
// the app does, and ask each model. A checker reads the answer: the first line must hold the right number or name, and
// every number in the answer must be in the record (or the question). One JSON line per answer, then a score per model.
//   node scripts/bundle-node.mjs tools/svagcheck.ts dist/tools/svagcheck.mjs
//   node dist/tools/svagcheck.mjs [--only N] MODEL...
import os from 'node:os';
import path from 'node:path';
import { mintTokens, takeRequest } from '../packages/gateway/src/operatorGrant.ts';
import { trimList, trimWallet, trimToken, trimCreator, SVAG_TOKEN } from '../packages/gateway/src/svag.ts';
import { chat } from '../packages/cli/src/sdk.ts';
import { matchSvag, svagText, antc, usd, type SvagAnswer, type SvagHit } from '../packages/app/src/lib/svag.ts';
import { docsMessage } from '../packages/app/src/lib/docs.ts';
import { saltLine } from '../packages/attest/src/cacheTag.ts';
import { dateLine } from '../packages/attest/src/dateLine.ts';

const SECRETS = path.join(os.homedir(), 'work/.secrets');
const GRANT = path.join(os.homedir(), 'work/chat/.data/operator-grant.json');
const B = 'https://svagbot.com/api/v1';
const argv = process.argv.slice(2);
const flag = (k: string) => { const i = argv.indexOf('--' + k); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const only = flag('only'); const dry = argv.includes('--dry'); if (dry) argv.splice(argv.indexOf('--dry'), 1);
const models = argv;
type Want = 'total' | 'payouts' | 'creator' | 'fees' | 'earned';
/** 30 questions in English, Turkish, Chinese and Spanish, with public addresses from SVAG's own payout list and launches. */
const QS: [string, Want][] = [
  ["How much has 0x796EfFE3AF0730F948aEB5e94552A31ded390FD7 earned from SVAG?", "total"],
  ["What has 0x177A49B83a8c62FB11A7b03E36D57ecE73702d64 received from SVAG so far?", "total"],
  ["Who launched $SIGN and where do its fees go?", "creator"],
  ["Where do the fees of $JUGGLES go?", "fees"],
  ["What have the tokens of @mksvibe earned on SVAG?", "earned"],
  ["How many payouts has 0x7D187362ACAB12d838eF510E885Bebe277b34898 had from SVAG?", "payouts"],
  ["Who created $STONKS on svag?", "creator"],
  ["How much did 0x0786fcE108354E5dFb245BC25B147F9754AD15DA get from SVAG?", "total"],
  ["0xB455B057526CEe3EeF23e2F93a36C74346C66576 SVAG'den ne kadar kazandı?", "total"],
  ["$MUNCH tokenini kim çıkardı ve ücretler nereye gidiyor?", "creator"],
  ["@slajna93 SVAG'de ne kadar kazandı?", "earned"],
  ["0xC02997Fc922741c4Af6844d302008BbB344EbFe2 cüzdanı SVAG'den kaç ödeme aldı?", "payouts"],
  ["$SUMMIT ücretleri nereye gidiyor?", "fees"],
  ["0x395e9b25043842DDe5bCdFE18EC125bDe88067F5 SVAG'den ne kadar ANTc aldı?", "total"],
  ["$SVAG'yi kim başlattı?", "creator"],
  ["@Dipdas2001 SVAG'de tokenleriyle ne kadar kazandı?", "earned"],
  ["0x28A82A63ed0d1B98a10Bf0D103c9f39a3a2b4655 从SVAG赚了多少?", "total"],
  ["谁发行了$NOGGIN，手续费去哪里？", "creator"],
  ["@svag_cat 在SVAG上赚了多少？", "earned"],
  ["0xF523d114388B54e1dBBE56e401b8707e1ad3Fd7A 从SVAG收到了多少奖励？", "total"],
  ["$BLOCKY 的手续费去哪里？", "fees"],
  ["0xc7A59BBA416D83Ab7b0064474979448A5E69805f 从SVAG收到多少笔派息？", "payouts"],
  ["$ERA 是谁发行的？", "creator"],
  ["¿Cuánto ha ganado 0x2CF4409a2FC28dA9590a966364E6b5841D401f3d con SVAG?", "total"],
  ["¿Quién lanzó $TRENCH y a dónde van sus comisiones?", "creator"],
  ["¿Cuánto han ganado los tokens de @nobipinkboop en SVAG?", "earned"],
  ["¿Cuántos pagos ha recibido 0xD0B3f02a7cE7669Acb6EAF251E719f62426BE440 de SVAG?", "payouts"],
  ["¿A dónde van las comisiones de $CLANG?", "fees"],
  ["¿Quién creó $SNIFF en svag?", "creator"],
  ["¿Qué ha recibido 0x796EfFE3AF0730F948aEB5e94552A31ded390FD7 de SVAG?", "total"],
];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function get(p: string): Promise<any> {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`${B}/${p}`, { headers: { accept: 'application/json', 'user-agent': 'r0 (r0.computer)' }, redirect: 'error' });
    if (r.status === 429) { await sleep(5000 * (i + 1)); continue; }
    if (!r.ok) throw new Error(`svag ${r.status} ${p}`);
    await sleep(1200);
    return r.json();
  }
  throw new Error('svag 429');
}
const list = trimList(await get('launches?limit=100&sort=new'));
const wallets = (await get('payouts'))?.totals?.wallets;
console.error(`svag list: ${list.length} tokens, ${wallets} wallets`);
const recs = new Map<string, SvagAnswer>();
async function record(h: SvagHit): Promise<SvagAnswer> {
  const k = h.q.toLowerCase();
  if (recs.has(k)) return recs.get(k)!;
  const fetchedAt = new Date().toISOString();
  let a: SvagAnswer;
  if (h.kind === 'creator') a = { source: 'svag', fetchedAt, kind: 'creator', creator: trimCreator(await get(`creators/${h.q.slice(1)}`)) };
  else if (h.kind === 'token') { const t = await get(`launches/${h.q}`); const bd = await get(`launches/${h.q}/burn-dividends`).catch(() => undefined); a = { source: 'svag', fetchedAt, kind: 'token', official: k === SVAG_TOKEN, token: trimToken(t, bd) }; }
  else { const w = await get(`wallets/${h.q}`); const e = await get(`earned/${h.q}?limit=1`).catch(() => undefined); a = { source: 'svag', fetchedAt, kind: 'wallet', wallets, wallet: trimWallet(w, e) }; }
  recs.set(k, a);
  return a;
}
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const strip = (s: string) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, '').replace(/0x[0-9a-fA-F]{6,}/g, '').replace(/0x[0-9a-fA-F]*…[0-9a-fA-F]*/g, '');
/** Numbers as written, with both readings of a comma (decimal or thousands). */
function nums(s: string): string[][] {
  return (strip(s).match(/\d[\d.,]*\d|\d/g) ?? []).map((n) => {
    const a = n.replace(/,/g, ''), b = n.replace(/\./g, '').replace(/,/g, '.');
    return [...new Set([a, b].map((x) => x.replace(/\.$/, '')).map((x) => (/^\d+\.\d*?0+$/.test(x) ? x.replace(/0+$/, '').replace(/\.$/, '') : x)))];
  });
}
function allowed(record: string, q: string): Set<string> {
  const ok = new Set<string>();
  for (const v of [...nums(record), ...nums(q)]) for (const x of v) { ok.add(x); ok.add(String(Number(x))); }
  MONTHS.forEach((m, i) => { if (record.toLowerCase().includes(m)) { ok.add(String(i + 1)); ok.add(String(i + 1).padStart(2, '0')); } });
  for (const n of ['0', '1', '2', '3', '4', '5', '100']) ok.add(n); // list numbers and plain counting words written as digits
  return ok;
}
function expected(w: Want, a: SvagAnswer): string[] {
  if (w === 'total') { const x = a.wallet?.received?.antc; return x ? [antc(x)] : ['no']; }
  if (w === 'payouts') return [String(a.wallet?.received?.payouts ?? 0)];
  if (w === 'creator') return [a.token?.creator ?? '@'];
  if (w === 'earned') return [usd(a.creator?.earnedUsd ?? 0).replace(' USD', '')];
  const f = a.token?.fees ?? {}; const out = new Set<string>();
  if (a.token?.creator) out.add(a.token.creator);
  for (const p of [f.buy, f.sell]) for (const v of Object.values(p ?? {})) if (typeof v === 'number' && v > 0) out.add(`${+v.toFixed(2)}%`);
  if (typeof f.buyTaxPct === 'number') out.add(`${+f.buyTaxPct.toFixed(2)}%`);
  return [...out];
}
const firstLine = (s: string) => (s.split('\n').map((l) => l.replace(/[*#>`]/g, '').trim()).find(Boolean) ?? ''); // not '_': handles hold it
function holds(line: string, want: string[]): boolean {
  const L = line.toLowerCase(), nl = nums(line).flat();
  return want.some((w) => w.startsWith('@') ? L.includes(w.toLowerCase()) || L.includes(w.slice(1).toLowerCase()) : w === 'no' ? /no |0 |没有|ningún|hiç|yok/i.test(line) : /%$/.test(w) ? nl.includes(w.slice(0, -1)) && /%|percent|yüzde|por ciento|百分/.test(line) : nl.includes(w.replace(/,/g, '')) || L.includes(w));
}
const score: Record<string, number> = {};
for (const [i, [q, want]] of QS.entries()) {
  if (only && String(i + 1) !== only) continue;
  const m = matchSvag(q, list);
  const h = m.hits[0];
  if (!h) { console.log(JSON.stringify({ n: i + 1, q, err: 'no chip' })); continue; }
  const a = await record(h);
  const text = svagText(h, a);
  const exp = expected(want, a);
  if (dry) { console.log(JSON.stringify({ n: i + 1, q, hit: h, exp, first: text.split('\n')[2] })); continue; }
  const ok = allowed(text, q);
  for (const model of models) {
    const system = [saltLine(Math.random().toString(36).slice(2, 10)), dateLine(new Date())].join('\n\n');
    const user = [docsMessage([{ name: `svag ${h.label}`, text }]), q].join('\n\n');
    let answer = '';
    takeRequest(GRANT);
    try {
      const res = await chat({ messages: [{ role: 'system', content: system }, { role: 'user', content: user }] as any, model, receipt: false, maxTokens: 1000, pace: 'standard', effort: 'none',
        onDelta: (d) => { answer += d; }, tokens: (n) => mintTokens(path.join(SECRETS, 'issuer-key.json'), n, GRANT) });
      if (!res.sent) throw new Error('a check failed, nothing was sent');
    } catch (e: any) { console.log(JSON.stringify({ n: i + 1, q, model, err: String(e?.message ?? e).slice(0, 200) })); continue; }
    const fl = firstLine(answer);
    const extra = nums(answer).filter((v) => !v.some((x) => ok.has(x) || ok.has(String(Number(x))))).map((v) => v[0]);
    const pass = holds(fl, exp) && !extra.length;
    score[model] = (score[model] ?? 0) + (pass ? 1 : 0);
    console.log(JSON.stringify({ n: i + 1, q, model, pass, first: fl, exp, extra, answer }));
  }
}
console.log(JSON.stringify({ score, of: only ? 1 : QS.length }));
