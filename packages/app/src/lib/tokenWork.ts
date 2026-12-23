// U-tokenworker: make and finish Privacy Pass tokens in a Web Worker (tokenWorker.ts), with the same code on the main
// thread as the fallback when a worker cannot start (old browser, blocked, or it dies). Results are the same either
// way; a refusal from the token code (for example a wrong signature) is passed on, never retried on the main thread.
import type { SavedPending } from '../../../attest/src/credits.ts';

export interface Prepared { request: Uint8Array; save(): SavedPending }
type Waiting = { ok(v: any): void; no(e: Error): void; progress?: (i: number) => void };

class WorkerGone extends Error {}
let worker: Worker | null | undefined; // undefined: not tried yet; null: not available here
let ready: Promise<boolean> | undefined;
let seq = 0;
const waiting = new Map<number, Waiting>();

function gone(why: string) {
  worker?.terminate();
  worker = null;
  for (const w of waiting.values()) w.no(new WorkerGone(why));
  waiting.clear();
}

/** The worker, once it said it is ready; null when it cannot run here (then the main thread does the work). */
function start(): Promise<boolean> {
  if (worker === null) return Promise.resolve(false);
  if (ready) return ready;
  if (typeof Worker === 'undefined' || (globalThis as any).__r0NoTokenWorker) { worker = null; return Promise.resolve(false); }
  return (ready = new Promise<boolean>((resolve) => {
    try {
      const w = new Worker(new URL('./tokenWorker.ts', import.meta.url), { type: 'module' });
      worker = w;
      const t = setTimeout(() => { gone('the token worker did not start'); resolve(false); }, 10_000);
      w.onmessage = (e: MessageEvent<any>) => {
        const d = e.data;
        if (d?.ready) { clearTimeout(t); resolve(true); return; }
        const job = waiting.get(d?.id);
        if (!job) return;
        if ('progress' in d) { job.progress?.(d.progress); return; }
        waiting.delete(d.id);
        d.ok ? job.ok(d.value) : job.no(new Error(d.error));
      };
      w.onerror = (e) => { e.preventDefault?.(); clearTimeout(t); gone('the token worker failed'); resolve(false); };
    } catch { worker = null; resolve(false); }
  }));
}

async function run<T>(msg: Record<string, unknown>, progress?: (i: number) => void): Promise<T | WorkerGone> {
  if (!(await start()) || !worker) return new WorkerGone('no worker');
  const id = ++seq, w = worker;
  return new Promise<T | WorkerGone>((ok, no) => {
    waiting.set(id, { ok, no: (e) => (e instanceof WorkerGone ? ok(e) : no(e)), progress });
    w.postMessage({ ...msg, id });
  });
}

/** n blinded token requests for the issuer key (SPKI bytes), with what is needed to finish them later. */
export async function prepareTokens(pk: Uint8Array, origin: string[] | undefined, n: number, onProgress?: (i: number) => void): Promise<Prepared[]> {
  const r = await run<{ request: Uint8Array; saved: SavedPending }[]>({ op: 'prepare', pk, origin, n }, onProgress);
  if (!(r instanceof WorkerGone)) return r.map((x) => ({ request: x.request, save: () => x.saved }));
  const { prepareToken } = await import('../../../attest/src/credits.ts'); // U4: token libraries load when credits are made
  const out: Prepared[] = [];
  for (let i = 0; i < n; i++) { out.push(await prepareToken(pk, origin)); if (i % 10 === 0) { onProgress?.(i); await new Promise((r) => setTimeout(r, 0)); } }
  return out;
}

/** The finished tokens for requests prepared earlier (also after a reload) and the issuer's responses. */
export async function finalizeTokens(pk: Uint8Array, saved: SavedPending[], responses: Uint8Array[], origin?: string[]): Promise<string[]> {
  const r = await run<string[]>({ op: 'finalize', pk, saved, responses, origin });
  if (!(r instanceof WorkerGone)) return r;
  const { finalizeSaved } = await import('../../../attest/src/credits.ts');
  return finalizeSaved(pk, saved, responses, origin);
}

/** For tests: forget the worker so the next call starts a new one (or the fallback). */
export function resetTokenWorker(): void { gone('reset'); worker = undefined; ready = undefined; }
