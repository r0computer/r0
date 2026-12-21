// U-safari: WebKit (Safari, every iOS browser) has no async iterator on ReadableStream, so
// `for await (const c of stream)` throws "undefined is not a function". r0's own code reads streams with a
// reader loop (attest streamChunks); this fills the gap only when it is missing, for bundled libraries.
const proto = (globalThis as any).ReadableStream?.prototype;
if (proto && typeof proto[Symbol.asyncIterator] !== 'function') {
  const values = async function* (this: ReadableStream, opts?: { preventCancel?: boolean }) {
    const reader = this.getReader();
    let finished = false;
    try {
      for (;;) { const { value, done } = await reader.read(); if (done) { finished = true; return; } yield value; }
    } finally {
      if (!finished && !opts?.preventCancel) await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  };
  Object.defineProperty(proto, 'values', { value: values, writable: true, configurable: true });
  Object.defineProperty(proto, Symbol.asyncIterator, { value: values, writable: true, configurable: true });
}
export {};
