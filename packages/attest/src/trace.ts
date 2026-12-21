// U5: opt-in timing trace for profiling the model check. Does nothing unless a test page sets globalThis.__r0trace = [].
// Holds only step names and times (never contents); it stays in the page and is never sent anywhere.
export function traced<T>(label: string, p: Promise<T>): Promise<T> {
  const t = (globalThis as any).__r0trace;
  if (!Array.isArray(t)) return p;
  const start = performance.now();
  return p.finally(() => { t.push({ label, start: Math.round(start), end: Math.round(performance.now()) }); });
}
