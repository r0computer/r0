// SA-memsoak: junk free-credit claims from many IPv6 /64s against a LOCAL gateway (mock upstream, trusts X-Forwarded-For).
// Prints latency and RSS per 10,000. Usage: node tools/soak-free.mjs <port> <gateway pid> [total] [concurrency] [path]
import fs from 'node:fs'; import { randomBytes } from 'node:crypto';
const [port, pid, total = '150000', conc = '32', path = '/credits/free'] = process.argv.slice(2);
const rss = () => Math.round(Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) / 1024);
const N = Number(total); let next = 0, done = 0, ms = 0, codes = {};
async function w() { while (next < N) { const i = next++; const t = performance.now();
  const ip = `2001:db8:${(i >> 16).toString(16)}:${(i & 0xffff).toString(16)}::1`;
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'x-forwarded-for': ip }, body: JSON.stringify({ requests: Array.from({ length: 20 }, () => randomBytes(8).toString('hex')) }) });
  await r.arrayBuffer(); codes[r.status] = (codes[r.status] ?? 0) + 1; ms += performance.now() - t;
  if (++done % 10000 === 0) { console.log(done, 'avg ms', (ms / 10000).toFixed(1), 'rss', rss(), JSON.stringify(codes)); ms = 0; codes = {}; } } }
await Promise.all(Array.from({ length: Number(conc) }, w));
