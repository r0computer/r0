// r0-enclave: runs inside an Intel TDX confidential VM next to an OpenAI-compatible model server (llama.cpp server
// or vLLM, listening on 127.0.0.1 inside the VM). It is the VM's only exposed service.
//
//   GET  /attestation?nonce=<64 hex>   attestation document (see attest/src/ownEnclave.ts) with a fresh TDX quote
//   POST /v1/chat/completions          EHBP-sealed request (header Ehbp-Encapsulated-Key), sealed streamed answer
//   GET  /health
//
// The X-Wing key pair is generated in memory at start and never leaves the VM. Request and answer bodies are never
// logged. Quotes come from the kernel's configfs-tsm interface (/sys/kernel/config/tsm/report). Without TDX the
// server refuses to start unless R0_ENCLAVE_SIMULATED=1, and then every document says "simulated".
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes as nodeRandom } from 'node:crypto';
import { xwing, KEM_XWING } from '../../attest/src/hpke.ts';
import { openRequest, responseSealer, EhbpError } from '../../attest/src/ehbp.ts';
import { bytesToHex, hexToBytes, randomBytes } from '../../attest/src/bytes.ts';
import { reportDataFor, type OwnEnclaveDoc } from '../../attest/src/ownEnclave.ts';
import { rtmr3Events, type DstackEvent } from '../../attest/src/dstack.ts';

export interface EnclaveOpts {
  model: string;
  /** OpenAI-compatible chat completions URL of the model server inside the VM. */
  backend: string;
  compose: string;           // sha256 hex of the deployed configuration (from the dstack event log when present)
  eventLog?: DstackEvent[];
  image?: string;
  simulated?: boolean;
  quote?: (reportData: Uint8Array) => Promise<Uint8Array>;
  fetchImpl?: typeof fetch;
  maxBody?: number;
}

const TSM = '/sys/kernel/config/tsm/report';
/** TDX quote through configfs-tsm (Linux 6.7+). */
export async function tsmQuote(reportData: Uint8Array): Promise<Uint8Array> {
  const dir = path.join(TSM, 'r0-' + nodeRandom(6).toString('hex'));
  fs.mkdirSync(dir);
  try {
    fs.writeFileSync(path.join(dir, 'inblob'), reportData);
    const provider = fs.readFileSync(path.join(dir, 'provider'), 'utf8').trim();
    if (provider !== 'tdx_guest') throw new Error('not a TDX guest: ' + provider);
    return new Uint8Array(fs.readFileSync(path.join(dir, 'outblob')));
  } finally { fs.rmdirSync(dir); }
}

export function createEnclave(o: EnclaveOpts) {
  if (!o.simulated && !o.quote && !fs.existsSync(TSM)) throw new Error('no TDX quote interface (configfs-tsm); set R0_ENCLAVE_SIMULATED=1 for a labelled simulation');
  if (!/^[0-9a-f]{64}$/.test(o.compose)) throw new Error('compose must be a sha256 hex');
  const kp = xwing.keypair!(randomBytes(32));
  const pk = bytesToHex(kp.pk);
  const quote = o.quote ?? tsmQuote;
  const f = o.fetchImpl ?? fetch;
  const maxBody = o.maxBody ?? 2_000_000;

  async function attestation(nonce: string): Promise<OwnEnclaveDoc> {
    const rd = reportDataFor(nonce, pk, o.compose);
    const base = { v: 1 as const, kind: 'r0-own-enclave' as const, model: o.model, kem: KEM_XWING, ehbpKey: pk, build: { compose: o.compose, ...(o.image ? { image: o.image } : {}) } };
    if (o.simulated) return { ...base, tee: 'simulated', reportData: rd };
    return { ...base, tee: 'tdx', quote: bytesToHex(await quote(hexToBytes(rd))), ...(o.eventLog ? { eventLog: o.eventLog } : {}) };
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    let url: URL; // "//" is not a URL; an error thrown here would end the process
    try { url = new URL(req.url ?? '/', 'http://enclave'); } catch { res.statusCode = 400; res.end(); req.resume(); return; }
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    try {
      if (req.method === 'GET' && url.pathname === '/health') return send(200, { ok: true, model: o.model, simulated: !!o.simulated });
      if (req.method === 'GET' && url.pathname === '/attestation') {
        const nonce = (url.searchParams.get('nonce') ?? '').toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(nonce)) return send(400, { error: 'nonce must be 32 bytes hex' });
        return send(200, await attestation(nonce));
      }
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        const chunks: Buffer[] = []; let n = 0;
        for await (const c of req) { n += c.length; if (n > maxBody) return send(413, { error: 'too large' }); chunks.push(c as Buffer); }
        let opened;
        try { opened = openRequest(KEM_XWING, kp.sk, String(req.headers['ehbp-encapsulated-key'] ?? ''), new Uint8Array(Buffer.concat(chunks))); }
        catch (e) { return send(400, { error: e instanceof EhbpError ? e.code : 'could not open request' }); }
        let body: any;
        try { body = JSON.parse(new TextDecoder().decode(opened.plaintext)); } catch { return send(400, { error: 'bad json' }); }
        if (body?.model !== o.model || !Array.isArray(body.messages)) return send(400, { error: 'unknown model or no messages' });
        const up = await f(o.backend, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, stream: true }) });
        const sealer = responseSealer(opened);
        res.writeHead(up.ok ? 200 : 502, { 'content-type': 'application/octet-stream', 'ehbp-response-nonce': sealer.nonceHex, 'cache-control': 'no-store' });
        if (!up.body) { res.end(sealer.seal(new TextEncoder().encode('data: {"error":{"message":"model server unavailable"}}\n\n'))); return; }
        for await (const c of up.body as any) res.write(sealer.seal(new Uint8Array(c)));
        return res.end();
      }
      send(404, { error: 'not found' });
    } catch {
      if (!res.headersSent) send(500, { error: 'internal error' }); else res.end();
    }
  }
  return { handle, attestation, publicKey: pk };
}

if (process.argv[1] && /r0-enclave(\.m?js)?$|enclave[\\/]src[\\/]server\.ts$/.test(process.argv[1])) {
  const env = process.env;
  const composeFile = env.R0_COMPOSE_FILE ?? '/app/docker-compose.yml';
  // Under dstack the boot event log (RTMR3) holds the measured compose hash: use it, and hand the log to verifiers.
  const eventLog: DstackEvent[] | undefined = env.R0_EVENT_LOG_FILE && fs.existsSync(env.R0_EVENT_LOG_FILE) ? JSON.parse(fs.readFileSync(env.R0_EVENT_LOG_FILE, 'utf8')) : undefined;
  const measured = eventLog ? rtmr3Events(eventLog)['compose-hash'] : undefined;
  const compose = measured ?? env.R0_COMPOSE_HASH ?? (fs.existsSync(composeFile) ? (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(composeFile)).digest('hex') : '');
  const e = createEnclave({ eventLog, model: env.R0_MODEL ?? '', backend: env.R0_MODEL_URL ?? 'http://127.0.0.1:8000/v1/chat/completions', compose, image: env.R0_IMAGE, simulated: env.R0_ENCLAVE_SIMULATED === '1' });
  const port = Number(env.PORT ?? 8443), host = env.HOST ?? '0.0.0.0';
  http.createServer((q, s) => { e.handle(q, s); }).listen(port, host);
  console.log(JSON.stringify({ event: 'start', model: env.R0_MODEL, simulated: env.R0_ENCLAVE_SIMULATED === '1', port }));
}
