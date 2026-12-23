// U-tokenworker: Privacy Pass blinding and finishing (blind RSA with pure-JS big numbers) off the page's main thread,
// so a free-credit claim or a purchase does not freeze taps and typing. Same build, same origin (worker-src 'self'),
// so it is covered by the build's hashes like every other script. Only tokenWork.ts talks to it.
import { prepareToken, finalizeSaved } from '../../../attest/src/credits.ts';

type Job = { id: number; op: 'prepare'; pk: Uint8Array; origin?: string[]; n: number } | { id: number; op: 'finalize'; pk: Uint8Array; origin?: string[]; saved: { t: string; i: string }[]; responses: Uint8Array[] };

self.onmessage = async (e: MessageEvent<Job>) => {
  const j = e.data;
  try {
    if (j.op === 'prepare') {
      const out: { request: Uint8Array; saved: { t: string; i: string } }[] = [];
      for (let i = 0; i < j.n; i++) {
        const t = await prepareToken(j.pk, j.origin);
        out.push({ request: t.request, saved: t.save() });
        if (i % 10 === 0) (self as any).postMessage({ id: j.id, progress: i });
      }
      (self as any).postMessage({ id: j.id, ok: true, value: out });
    } else {
      (self as any).postMessage({ id: j.id, ok: true, value: await finalizeSaved(j.pk, j.saved, j.responses, j.origin) });
    }
  } catch (err: any) {
    (self as any).postMessage({ id: j.id, ok: false, error: String(err?.message ?? err) });
  }
};
(self as any).postMessage({ ready: true });
