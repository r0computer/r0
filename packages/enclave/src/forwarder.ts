// S1-seal (PREPARED, NOT LIVE): the Shielded forwarder. It runs inside an attested CPU enclave (Intel TDX), so that
// r0's gateway can no longer read Shielded messages while they pass. The device checks its attestation, seals the
// request to the key born inside it (EHBP, X-Wing), and the forwarder opens it, calls OpenRouter over TLS from inside
// the enclave, and seals every answer chunk back to the device. OpenRouter and the model's provider still read the
// text (with the personal details the device found already swapped for placeholders); r0 does not.
//
// What stays outside, in the gateway: blind credits, invite tickets, trial tokens and the daily spend cap. The gateway
// sees the model id, the sealed size and the cost of each answer (a trailer), nothing else.
//
//   GET  /attestation?nonce=<64 hex>   attestation document: the forwarder's key and the deployment, bound by a quote
//   POST /provision                     once per boot: { openrouterKey, gatewayToken } sealed to the forwarder's key by
//                                       the owner's tool after it checked the attestation (tools/seal-provision.ts)
//   POST /v1/shielded                   from the gateway only (x-r0-gateway token). Headers: ehbp-encapsulated-key,
//                                       x-r0-model (r0 id), x-r0-upstream, x-r0-only, x-r0-max-tokens. Body: the sealed
//                                       { model, messages, max_tokens } from the device. Answer: sealed SSE frames,
//                                       trailer x-r0-cost (USD) for the gateway's cap.
//   GET  /health
//
// The privacy settings of the upstream call (zero data retention, no data collection, pinned endpoints, no fallbacks,
// no user field) are in this measured code, so the gateway cannot change them. Request and answer bodies are never
// logged. Without TDX it refuses to start unless R0_ENCLAVE_SIMULATED=1, and then every document says "simulated".
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { xwing, KEM_XWING } from '../../attest/src/hpke.ts';
import { openRequest, responseSealer, EhbpError } from '../../attest/src/ehbp.ts';
import { bytesToHex, hexToBytes, randomBytes } from '../../attest/src/bytes.ts';
import { sealReportData, SEAL_KIND, type SealDoc } from '../../attest/src/shieldSealDoc.ts';
import { signRecord, qHash, aHash, type ShieldRecord } from '../../attest/src/shieldRecord.ts';
import { cleanMessages, programRequest, toolCallDeltas } from '../../gateway/src/shieldedFields.ts';
import { ed25519 } from '@noble/curves/ed25519.js';
import { tsmQuote } from './tsm.ts';

export const OPENROUTER_CHAT = 'https://openrouter.ai/api/v1/chat/completions';
/** S1-terms: the same fixed attribution as the gateway's path (OpenRouter asks for it); nothing about the user. */
export const ATTRIBUTION = Object.freeze({ 'HTTP-Referer': 'https://app.r0.computer', 'X-Title': 'r0' });

export interface ForwarderOpts {
  compose: string;           // sha256 hex of the deployed configuration
  image?: string;
  simulated?: boolean;
  quote?: (reportData: Uint8Array) => Promise<Uint8Array>;
  eventLog?: SealDoc['eventLog'];
  fetchImpl?: typeof fetch;
  upstream?: string;
  maxBody?: number;
  /** answers longer than this are cut (tokens); the gateway's own cap per model is lower */
  maxTokens?: number;
  /** PHALA-shield: the provider key and the gateway token as encrypted secrets (Phala encrypts them to this app's key;
   *  only the enclave opens them). Without them, POST /provision once per boot as before. */
  providerKey?: string;
  gatewayToken?: string;
  now?: () => Date;
}

/** PHALA-shield: the record's salt and the record itself go to the device as the last sealed frame before [DONE]. */
export const RECORD_FRAME = 'r0_record';

export function createForwarder(o: ForwarderOpts) {
  if (!/^[0-9a-f]{64}$/.test(o.compose)) throw new Error('compose must be a sha256 hex');
  const kp = xwing.keypair!(randomBytes(32));
  const pk = bytesToHex(kp.pk);
  // PHALA-shield: the record signing key, born here and never leaving; its public half is bound in every quote
  const signSk = randomBytes(32), signKey = bytesToHex(ed25519.getPublicKey(signSk));
  const now = o.now ?? (() => new Date());
  const quote = o.quote ?? tsmQuote;
  const f = o.fetchImpl ?? fetch;
  const maxBody = o.maxBody ?? 2_000_000;
  let secrets: { openrouterKey: string; gatewayToken: Uint8Array } | undefined =
    o.providerKey && o.gatewayToken && o.gatewayToken.length >= 32 ? { openrouterKey: o.providerKey, gatewayToken: new TextEncoder().encode(o.gatewayToken) } : undefined;
  const upstreamUrl = o.upstream ?? OPENROUTER_CHAT, host = new URL(upstreamUrl).host;

  async function attestation(nonce: string): Promise<SealDoc> {
    const rd = sealReportData(nonce, pk, o.compose, signKey);
    const base = { v: 1 as const, kind: SEAL_KIND, kem: KEM_XWING, ehbpKey: pk, signKey, provisioned: !!secrets, build: { compose: o.compose, ...(o.image ? { image: o.image } : {}) } };
    if (o.simulated) return { ...base, tee: 'simulated', reportData: rd };
    return { ...base, tee: 'tdx', quote: bytesToHex(await quote(hexToBytes(rd))), ...(o.eventLog ? { eventLog: o.eventLog } : {}) };
  }

  const gatewayOk = (h: string | string[] | undefined) => {
    if (!secrets || typeof h !== 'string') return false;
    const a = new TextEncoder().encode(h);
    return a.length === secrets.gatewayToken.length && timingSafeEqual(a, secrets.gatewayToken);
  };

  async function readBody(req: http.IncomingMessage): Promise<Uint8Array | undefined> {
    const chunks: Buffer[] = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > maxBody) return undefined; chunks.push(c as Buffer); }
    return new Uint8Array(Buffer.concat(chunks));
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    let url: URL;
    try { url = new URL(req.url ?? '/', 'http://forwarder'); } catch { res.statusCode = 400; res.end(); req.resume(); return; }
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    try {
      if (req.method === 'GET' && url.pathname === '/health') return send(200, { ok: true, provisioned: !!secrets, simulated: !!o.simulated });
      if (req.method === 'GET' && url.pathname === '/attestation') {
        const nonce = (url.searchParams.get('nonce') ?? '').toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(nonce)) return send(400, { error: 'nonce must be 32 bytes hex' });
        return send(200, await attestation(nonce));
      }
      if (req.method === 'POST' && url.pathname === '/provision') {
        if (secrets) return send(409, { error: 'already provisioned; restart the enclave to change the key' });
        const body = await readBody(req); if (!body) return send(413, { error: 'too large' });
        let p: any;
        try { p = JSON.parse(new TextDecoder().decode(openRequest(KEM_XWING, kp.sk, String(req.headers['ehbp-encapsulated-key'] ?? ''), body).plaintext)); }
        catch { return send(400, { error: 'could not open' }); }
        if (typeof p?.openrouterKey !== 'string' || !/^sk-or-/.test(p.openrouterKey) || typeof p?.gatewayToken !== 'string' || p.gatewayToken.length < 32) return send(400, { error: 'need openrouterKey and a gatewayToken of 32+ characters' });
        secrets = { openrouterKey: p.openrouterKey, gatewayToken: new TextEncoder().encode(p.gatewayToken) };
        return send(200, { ok: true });
      }
      if (req.method === 'POST' && url.pathname === '/v1/shielded') {
        if (!secrets) return send(503, { error: 'not provisioned' });
        if (!gatewayOk(req.headers['x-r0-gateway'])) { req.resume(); return send(403, { error: 'gateway only' }); }
        const body = await readBody(req); if (!body) return send(413, { error: 'too large' });
        const h = (k: string) => String(req.headers[k] ?? '');
        const id = h('x-r0-model'), upstream = h('x-r0-upstream'), only = h('x-r0-only').split(',').filter(Boolean), cap = Number(h('x-r0-max-tokens'));
        if (!id || !upstream || !only.length || !Number.isSafeInteger(cap) || cap < 1) return send(400, { error: 'missing routing headers' });
        // programs (tools) only when the gateway says this model takes tools; the sealed body is rebuilt by the same rules
        const program = h('x-r0-program-sealed') === '1', toolsOk = h('x-r0-tools') === '1';
        let opened;
        try { opened = openRequest(KEM_XWING, kp.sk, h('ehbp-encapsulated-key'), body); }
        catch (e) { return send(400, { error: e instanceof EhbpError ? e.code : 'could not open request' }); }
        let b: any;
        try { b = JSON.parse(new TextDecoder().decode(opened.plaintext)); } catch { return send(400, { error: 'bad json' }); }
        // the device named the model inside the seal: the gateway priced the same one, or nothing is sent
        if (b?.model !== id) return send(400, { error: 'the sealed model is not the one paid for' });
        const rid = typeof b.rid === 'string' && /^[0-9a-f]{64}$/.test(b.rid) ? b.rid : undefined;
        if (!rid) return send(400, { error: 'no request id (rid): the record could not name this request' });
        let msgs: any[] | undefined, tools: unknown[] | undefined, toolChoice: string | undefined;
        if (program) {
          const req = programRequest(b, { name: id, maxOutput: cap, tools: toolsOk });
          if (typeof req === 'string') return send(400, { error: req });
          msgs = req.messages as any[]; tools = req.tools; toolChoice = req.toolChoice;
        } else msgs = cleanMessages(b.messages);
        if (!msgs) return send(400, { error: 'messages must be text with roles system, user and assistant' });
        const maxTokens = Math.min(cap, o.maxTokens ?? 32_000, Number.isSafeInteger(b.max_tokens) && b.max_tokens > 0 ? b.max_tokens : cap);
        let up: Response;
        try {
          up = await f(upstreamUrl, {
            method: 'POST',
            headers: { authorization: `Bearer ${secrets.openrouterKey}`, 'content-type': 'application/json', ...ATTRIBUTION },
            body: JSON.stringify({ model: upstream, messages: msgs, stream: true, max_tokens: maxTokens, usage: { include: true }, ...(tools ? { tools, tool_choice: toolChoice } : {}),
              provider: { zdr: true, data_collection: 'deny', only, allow_fallbacks: false } }),
            signal: AbortSignal.timeout(300_000),
          });
        } catch { return send(502, { error: 'provider unavailable' }); }
        if (!up.ok || !up.body) { up.body?.cancel().catch(() => {}); return send(up.status === 429 ? 503 : 502, { error: 'provider unavailable', status: up.status }); }
        const sealer = responseSealer(opened);
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'ehbp-response-nonce': sealer.nonceHex, 'cache-control': 'no-store', trailer: 'x-r0-cost, x-r0-tokens, x-r0-record' });
        // Minimal OpenAI-style chunks, as the gateway sends today: text, reasoning text, the end. Provider fields stay here.
        const enc = new TextEncoder(), dec = new TextDecoder(), reader = up.body.getReader();
        const out = (j: unknown) => res.write(sealer.seal(enc.encode(`data: ${JSON.stringify(j)}\n\n`)));
        let buf = '', cost: number | undefined, done = false, answer = '', model = '', usage = { prompt: 0, completion: 0 }, counted = false, record: ShieldRecord | undefined;
        try {
          while (!done) {
            const { value, done: end } = await reader.read();
            if (end) break;
            buf += dec.decode(value, { stream: true });
            let i: number;
            while ((i = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
              if (!line.startsWith('data:')) continue;
              const data = line.slice(5).trim();
              if (data === '[DONE]') { done = true; break; }
              let j: any; try { j = JSON.parse(data); } catch { continue; }
              if (typeof j?.usage?.cost === 'number') cost = j.usage.cost;
              if (Number.isSafeInteger(j?.usage?.prompt_tokens)) counted = true, usage = { prompt: j.usage.prompt_tokens, completion: Number.isSafeInteger(j.usage.completion_tokens) ? j.usage.completion_tokens : 0 };
              if (!model && typeof j?.model === 'string') model = j.model.slice(0, 200); // the model name as the provider reports it
              const c = j?.choices?.[0], delta = c?.delta?.content, rs = c?.delta?.reasoning, fin = c?.finish_reason;
              if (typeof rs === 'string' && rs) out({ choices: [{ delta: { reasoning: rs } }] });
              if (typeof delta === 'string' && delta) { answer += delta; out({ choices: [{ delta: { content: delta } }] }); }
              const tc = tools ? toolCallDeltas(c?.delta?.tool_calls) : undefined;
              if (tc) { answer += JSON.stringify(tc); out({ choices: [{ delta: { tool_calls: tc } }] }); } // tool calls count as answer bytes too
              if (typeof fin === 'string' && fin) out({ choices: [{ delta: {}, finish_reason: fin === 'length' ? 'length' : fin === 'tool_calls' && tools ? 'tool_calls' : 'stop' }] });
            }
          }
          // PHALA-shield: the record, signed here. Only the device gets the salt; the gateway gets the record alone.
          const salt = bytesToHex(randomBytes(32));
          record = signRecord({ at: now().toISOString().slice(0, 19) + 'Z', host, model: model || '(not reported)', rid, q: qHash(salt, rid, msgs), a: aHash(salt, answer), compose: o.compose, tokens: usage }, signSk);
          out({ [RECORD_FRAME]: record, salt });
          res.write(sealer.seal(enc.encode('data: [DONE]\n\n')));
        } finally {
          reader.cancel().catch(() => {});
          res.addTrailers({ 'x-r0-cost': cost === undefined ? 'unknown' : String(cost), ...(counted ? { 'x-r0-tokens': `${usage.prompt},${usage.completion}` } : {}), ...(record ? { 'x-r0-record': Buffer.from(JSON.stringify(record)).toString('base64url') } : {}) });
          res.end();
        }
        return;
      }
      send(404, { error: 'not found' });
    } catch {
      if (!res.headersSent) send(500, { error: 'internal error' }); else res.end();
    }
  }
  return { handle, attestation, publicKey: pk, signKey, provisioned: () => !!secrets };
}

if (process.argv[1] && /r0-forwarder(\.m?js)?$|enclave[\\/]src[\\/]forwarder\.ts$/.test(process.argv[1])) {
  const env = process.env;
  const fs = await import('node:fs');
  const composeFile = env.R0_COMPOSE_FILE ?? '/app/docker-compose.yml';
  // Under dstack the boot event log (RTMR3) holds the measured compose hash: use it, and hand the log to verifiers.
  const eventLog = env.R0_EVENT_LOG_FILE && fs.existsSync(env.R0_EVENT_LOG_FILE) ? JSON.parse(fs.readFileSync(env.R0_EVENT_LOG_FILE, 'utf8')) : undefined;
  const measured = eventLog ? (await import('../../attest/src/dstack.ts')).rtmr3Events(eventLog)['compose-hash'] : undefined;
  const compose = measured ?? env.R0_COMPOSE_HASH ?? (fs.existsSync(composeFile) ? (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(composeFile)).digest('hex') : '');
  const simulated = env.R0_ENCLAVE_SIMULATED === '1';
  if (!simulated && !fs.existsSync('/sys/kernel/config/tsm/report')) throw new Error('no TDX quote interface (configfs-tsm); set R0_ENCLAVE_SIMULATED=1 for a labelled simulation');
  const fw = createForwarder({ compose, eventLog, image: env.R0_IMAGE, simulated, upstream: env.R0_UPSTREAM, providerKey: env.R0_PROVIDER_KEY || undefined, gatewayToken: env.R0_GATEWAY_TOKEN || undefined });
  const port = Number(env.PORT ?? 8444), host = env.HOST ?? '0.0.0.0';
  http.createServer((q, s) => { void fw.handle(q, s); }).listen(port, host);
  console.log(JSON.stringify({ event: 'start', kind: 'r0-shielded-forwarder', simulated, port }));
}
