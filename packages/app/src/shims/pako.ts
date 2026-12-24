// TRACK-zk: the proof libraries ask pako for ungzip and inflate only; fflate (MIT) does the same, so pako (which
// carries Zlib-licensed code) is not bundled.
import { gunzipSync, decompressSync } from 'fflate';
export const ungzip = (b: Uint8Array) => gunzipSync(b);
export const inflate = (b: Uint8Array) => decompressSync(b);
export default { ungzip, inflate };
