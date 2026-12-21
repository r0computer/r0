// A POST whose answer is streamed and whose HTTP trailers can be read afterwards (Node's fetch drops them). Tinfoil
// reports the use of a sealed request there, because r0 cannot read the answer.
import https from 'node:https';
import http from 'node:http';

export interface TrailerReply { status: number; headers: Record<string, string>; body: AsyncIterable<Uint8Array>; /** complete only after the body ended */ trailers(): Record<string, string> }
export type TrailerPost = (url: string, headers: Record<string, string>, body: Uint8Array, timeoutMs?: number) => Promise<TrailerReply>;

const flat = (h: NodeJS.Dict<string | string[]>) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(', ') : v ?? '']));

export const trailerPost: TrailerPost = (url, headers, body, timeoutMs = 300_000) => new Promise((ok, no) => {
  const req = (url.startsWith('https:') ? https : http).request(url, { method: 'POST', headers: { ...headers, 'content-length': String(body.length) }, signal: AbortSignal.timeout(timeoutMs) }, (res) => {
    ok({ status: res.statusCode ?? 502, headers: flat(res.headers), body: res, trailers: () => flat(res.trailers) });
  });
  req.on('error', no);
  req.end(body);
});
/** The same shape over fetch (tests): no trailers. */
export const fetchPost = (f: typeof fetch): TrailerPost => async (url, headers, body, timeoutMs = 300_000) => {
  const r = await f(url, { method: 'POST', headers, body: body as any, signal: AbortSignal.timeout(timeoutMs) });
  return { status: r.status, headers: Object.fromEntries(r.headers), body: (async function* () { const rd = r.body?.getReader(); if (rd) for (;;) { const { value, done } = await rd.read(); if (done) return; if (value) yield value; } })(), trailers: () => ({}) };
};

/** U-websearch: web searches that may be sold per UTC day, so a day's cost has a ceiling. */
export const SEARCHES_PER_DAY = 40;

/** Number of web searches in Tinfoil's usage line ("prompt=1,...,web_search_calls=2,cost_usd=0.05"); 0 when none. */
export function searchCalls(usage: string | undefined): number {
  const n = Number(/(?:^|,)web_search_calls=(\d{1,6})(?:,|$)/.exec(usage ?? '')?.[1] ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** U-bind: searches nobody paid for. A changed client can switch the provider's web search on inside the sealed body,
 *  which costs r0 50 times a cheap message; r0 learns of it only afterwards. Past `max` a day the provider's chat
 *  models are withdrawn until the next UTC day, so the loss has a ceiling. */
export class DailyCount {
  private day = ''; private n = 0;
  constructor(readonly max = 60, private now: () => Date = () => new Date()) {}
  private roll() { const d = this.now().toISOString().slice(0, 10); if (d !== this.day) { this.day = d; this.n = 0; } }
  add(): number { this.roll(); return ++this.n; }
  /** Takes a place if one is left. The returned function gives it back (once, and only on the same day). */
  reserve(): (() => void) | undefined {
    if (this.over) return undefined;
    this.n++; const day = this.day; let held = true;
    return () => { this.roll(); if (held && this.day === day) this.n--; held = false; };
  }
  get over(): boolean { this.roll(); return this.n >= this.max; }
}
