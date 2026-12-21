// Only what r0 uses of the forked WebAssembly runtime.
declare module '@r0computer/onnxruntime-web' {
  export const env: { wasm: { numThreads?: number; wasmPaths?: string | { wasm?: string; mjs?: string }; wasmBinary?: ArrayBuffer | Uint8Array; proxy?: boolean } };
  export class Tensor { constructor(type: string, data: unknown, dims: number[]); readonly dims: number[]; readonly data: unknown }
  export class InferenceSession {
    static create(model: Uint8Array, options?: Record<string, unknown>): Promise<InferenceSession>;
    readonly inputNames: string[]; readonly outputNames: string[];
    run(feeds: Record<string, unknown>): Promise<Record<string, Tensor>>;
  }
}
