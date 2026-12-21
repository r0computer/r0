// X3-home: one line that says whether the API answers, read by the visitor's own browser from the public model list.
export interface Status { up: boolean; text: string }
export async function readStatus(f: typeof fetch, ms = 10_000): Promise<Status> {
  const down = { up: false, text: 'API is not answering' };
  try {
    const r = await f('/v1/models', { signal: AbortSignal.timeout(ms), credentials: 'omit', cache: 'no-store' });
    if (!r.ok) return down;
    const list = (await r.json())?.data;
    if (!Array.isArray(list)) return down;
    // The list holds only models whose enclave passed r0's check, so it can be empty while the API itself is fine.
    if (!list.length) return { up: true, text: 'API is up, but no model passes the hardware check right now' };
    return { up: true, text: `API is up, ${list.length} ${list.length === 1 ? 'model' : 'models'}` };
  } catch { return down; }
}
