export interface Req {
  method: string;
  path: string;                 // path without query
  query: URLSearchParams;
  headers: Record<string, string>;
  body: Uint8Array;
  ip?: string;                  // only set for direct (non-relayed) requests
  via: 'direct' | 'ohttp';
}
export interface Res {
  status: number;
  headers?: Record<string, string>;
  body?: Uint8Array | string | object;
  stream?: AsyncIterable<Uint8Array>;
}
export type Handler = (req: Req) => Promise<Res>;
export const json = (status: number, body: object, headers: Record<string, string> = {}): Res => ({ status, body, headers: { 'content-type': 'application/json', ...headers } });
