// TRACK-zk: the prover library also ships its WebAssembly inlined as a data: URL (8 MB of code, and a fetch the
// page's CSP refuses). r0 serves the same bytes from /track/bb/ instead (wasmPath), so the inlined copies are left out.
export default '';
