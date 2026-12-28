// PHALA-relay: a local stand-in for the dstack guest agent, so the enclave relay can run and be checked without
// Phala, without an account and without money. It answers POST /GetQuote on a unix socket like the real agent, with a
// quote in the TDX v4 layout and a boot event log that replays to its registers, including the "compose-hash" and
// "app-id" events. It has NO Intel signature: a real device check fails at "signed by Intel"; tests replace only that
// one step. Never use it for anything but tests and local runs.
import http from 'node:http';
import fs from 'node:fs';
import { createHash } from 'node:crypto';

export const RUNTIME_EVENT = 0x08000001;
const sha384 = (...b: Buffer[]) => createHash('sha384').update(Buffer.concat(b)).digest();

export interface SimEvent { imr: number; event_type: number; digest: string; event: string; event_payload: string }
export function simEvent(event: string, payloadHex: string, imr = 3): SimEvent {
  const t = Buffer.alloc(4); t.writeUInt32LE(RUNTIME_EVENT);
  const digest = sha384(t, Buffer.from(':'), Buffer.from(event), Buffer.from(':'), Buffer.from(payloadHex, 'hex')).toString('hex');
  return { imr, event_type: RUNTIME_EVENT, digest, event, event_payload: payloadHex };
}
export function replay(events: SimEvent[]): Buffer[] {
  const r = [0, 1, 2, 3].map(() => Buffer.alloc(48));
  for (const e of events) r[e.imr] = sha384(r[e.imr], Buffer.from(e.digest, 'hex'));
  return r;
}
/** A TDX v4 quote: header, TD report body (registers, attributes, report data), an empty signature section. */
export function simQuote(reportDataHex: string, rtmr: Buffer[], o: { debug?: boolean; mrTd?: Buffer } = {}): Buffer {
  const head = Buffer.alloc(48); head.writeUInt16LE(4, 0); head.writeUInt16LE(2, 2); head.writeUInt32LE(0x81, 4);
  const body = Buffer.alloc(584);
  if (o.debug) body[120] = 1;
  (o.mrTd ?? Buffer.alloc(48, 0x11)).copy(body, 136);
  rtmr.forEach((x, i) => x.copy(body, 328 + 48 * i));
  Buffer.from(reportDataHex.padEnd(128, '0'), 'hex').copy(body, 520);
  return Buffer.concat([head, body, Buffer.alloc(4)]);
}

export interface SimOpts { compose: string; appId: string; debug?: boolean; /** tamper with the log after the quote */ badLog?: boolean }
export function bootLog(o: SimOpts): SimEvent[] {
  return [
    simEvent('boot-firmware', 'aa'.repeat(32), 0), simEvent('kernel', 'bb'.repeat(32), 1), simEvent('initrd', 'cc'.repeat(32), 2),
    simEvent('system-preparing', ''), simEvent('app-id', o.appId.replace(/^0x/, '').toLowerCase()), simEvent('compose-hash', o.compose),
    simEvent('instance-id', 'dd'.repeat(20)), simEvent('boot-mr-done', ''), simEvent('key-provider', Buffer.from('kms').toString('hex')), simEvent('system-ready', ''),
  ];
}

/** Starts the stand-in on `socketPath`. Returns a function that stops it. */
export function startDstackSim(socketPath: string, o: SimOpts): Promise<() => Promise<void>> {
  const log = bootLog(o);
  const rtmr = replay(log);
  try { fs.unlinkSync(socketPath); } catch { /* none */ }
  const srv = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => {
      if (req.method !== 'POST' || req.url !== '/GetQuote') { res.writeHead(404); res.end(); return; }
      let rd = '';
      try { rd = String(JSON.parse(Buffer.concat(parts).toString('utf8')).report_data ?? ''); } catch { /* bad json */ }
      if (!/^[0-9a-f]{0,128}$/.test(rd)) { res.writeHead(400); res.end(); return; }
      const shown = o.badLog ? [...log.slice(0, 5), simEvent('compose-hash', 'ee'.repeat(32)), ...log.slice(6)] : log;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ quote: simQuote(rd, rtmr, o).toString('hex'), event_log: JSON.stringify(shown), report_data: rd }));
    });
  });
  return new Promise((ok) => srv.listen(socketPath, () => ok(() => new Promise<void>((done) => srv.close(() => done())))));
}
