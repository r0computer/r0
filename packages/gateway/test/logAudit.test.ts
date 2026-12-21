import { describe, it, expect } from 'vitest';
// @ts-expect-error plain JS script
import { audit, auditLine, allowedKeys } from '../../../scripts/log-audit.mjs';
import { log, setLogSink, unsafeValue } from '../src/log.ts';
import { valueProblem } from '../src/logRules.ts';

describe('log audit (item 104)', () => {
  const allowed = allowedKeys();
  it('everything log() writes passes, even when called with content it must drop', () => {
    const lines: string[] = [];
    setLogSink((l) => lines.push(l));
    log({ event: 'relay', route: 'POST /relay', status: 200, ms: 12, model: 'zai-org/GLM-5.3', ip: '203.0.113.9', prompt: 'my secret', headers: { a: 1 } });
    log({ event: 'keylog_anchor', tx: '0x' + 'ab'.repeat(32), chain: 'base-sepolia', count: 3 });
    setLogSink((l) => process.stdout.write(l + '\n'));
    expect(audit(lines.join('\n'), '', allowed).issues).toEqual([]);
  });
  it('catches what would break the promise', () => {
    const t = '"t":"2026-12-20T04:00"';
    const cases: [string, RegExp][] = [
      [`{${t},"event":"x","ip":"1.2.3.4"}`, /key "ip" is not allowed/],
      [`{${t},"event":"x from 198.51.100.7"}`, /IP address/],
      [`{${t},"event":"x","reason":"user@example.org"}`, /e-mail/],
      [`{${t},"event":"x","route":"GET /sync/${'ab'.repeat(16)}"}`, /long id|bare method/],
      [`{"t":"2026-12-20T04:00:31.123Z","event":"x"}`, /minute precision/],
      [`{${t},"event":{"nested":1}}`, /not a scalar/],
      ['Error: something at handler (/srv/app.js:10)', /not a JSON record/],
    ];
    for (const [line, why] of cases) expect(auditLine(line, allowed).join('; ')).toMatch(why);
    expect(audit('', 'r0 gateway: R0_OHTTP_ROTATE_MS=abc is not a whole number from 10000 to 86400000; using 86400000', allowed).issues).toEqual([]);
    expect(audit('', 'TypeError: cannot read x of undefined', allowed).issues).toEqual(['error line 1: unexpected error output']);
  });
  it('review 105a: encoded, compressed and mapped addresses, base64, missing files, only new lines', () => {
    const t = '"t":"2026-12-20T04:00"';
    const bad: [string, RegExp][] = [
      [`{${t},"event":"x from 2001:db8::1"}`, /IP address/],
      [`{${t},"event":"x from ::ffff:198.51.100.7"}`, /IP address/],
      [`{${t},"event":"x from fe80::1%25eth0"}`, /IP address/],
      [`{${t},"reason":"user%40example.org"}`, /e-mail/],
      [`{${t},"reason":"198%2E51%2E100%2E7"}`, /IP address/],
      [`{${t},"reason":"tok aGVsbG8gd29ybGQgdGhpcyBpcyBzZWNyZXQ="}`, /long id/],
    ];
    for (const [line, why] of bad) expect(auditLine(line, allowed).join('; ')).toMatch(why);
    const good = [
      `{${t},"event":"request","route":"POST /v1/chat/completions","status":200,"ms":12}`,
      `{${t},"event":"x","reason":"started at 04:00:31"}`,
      `{${t},"event":"x","model":"${'deepseek-ai/DeepSeek-V4-0324-Instruct-FP8'}"}`,
      `{${t},"event":"x","reason":"authenticationfailedtwice"}`,
    ];
    for (const line of good) expect(auditLine(line, allowed)).toEqual([]);
    expect(audit('', 'r0 gateway: listening on 2001:db8::1', allowed).issues).toEqual(['error line 1: warning holds an address or id']);
    expect(audit(undefined as any, '', allowed).issues).toEqual(['out log: missing, nothing audited']);
    const old = `{${t},"event":"x from 198.51.100.7"}`, fresh = `{${t},"event":"ok"}`;
    expect(audit([old, fresh].join('\n') + '\n', 'TypeError\n', allowed, [1, 1]).issues).toEqual([]);
    expect(audit([old, fresh].join('\n') + '\n', '', allowed, [1, 0]).lines).toBe(1);
    expect(audit(old + '\n', '', allowed, [5, 0]).issues).toEqual(['out line 1: "event" looks like an IP address']); // rotated: whole file
  });
  it('item 108: the logger drops at write time every value the audit would flag, and counts it', () => {
    const t = '"t":"2026-12-20T04:00"';
    const corpus: [string, string][] = [
      ['reason', 'from 198.51.100.7'], ['reason', '2001:db8::1'], ['reason', '::ffff:198.51.100.7'], ['reason', 'user%40example.org'],
      ['reason', 'user@example.org'], ['error', 'key ' + 'ab'.repeat(10)], ['reason', 'aGVsbG8gd29ybGQgdGhpcyBpcyBzZWNyZXQ='],
      ['route', 'GET /sync/' + 'ab'.repeat(16)], ['reason', '198%2E51%2E100%2E7'], ['event', 'x'.repeat(40) + '198.51.100.7'],
      ['reason', 'started at 04:00:31'], ['route', 'POST /v1/chat/completions'], ['model', 'deepseek-ai/DeepSeek-V4-0324-Instruct-FP8'],
      ['tx', '0x' + 'ab'.repeat(32)], ['reason', 'authenticationfailedtwice'], ['error', 'upstream timeout'], ['event', 'sync-push'],
    ];
    const lines: string[] = [];
    setLogSink((l) => lines.push(l));
    for (const [k, v] of corpus) {
      const audited = auditLine(`{${t},${JSON.stringify(k)}:${JSON.stringify(v)}}`, allowed).length > 0;
      expect(unsafeValue(k, v), `${k}=${v}`).toBe(audited); // the same rules in both places
      lines.length = 0; log({ event: 'e', [k]: v });
      expect(auditLine(lines[0], allowed), lines[0]).toEqual([]); // whatever was passed, the written line keeps the promise
      expect(JSON.parse(lines[0]).dropped ?? 0).toBe(audited ? 1 : 0);
    }
    lines.length = 0; log({ event: 'e', dropped: 5, reason: 'ok' });
    expect(JSON.parse(lines[0]).dropped).toBeUndefined(); // a caller cannot set the count
    setLogSink(() => {});
  });
  it('review 106: addresses with ports, base64url ids, tricky encodings, ids in routes; no false alarms on names', () => {
    const t = '"t":"2026-12-20T04:00"';
    const bad: [string, RegExp][] = [
      [`{${t},"reason":"from 2001:db8:85a3:0:0:8a2e:370:7334:443"}`, /IP address/],
      [`{${t},"reason":"from [2001:db8::1]:443"}`, /IP address/],
      [`{${t},"reason":"id Xk3_9fQ-2mZp8LwR7vYtNa"}`, /long id/],
      [`{${t},"reason":"tok Zm9vYmFyLWJhel9xdXV4LTEyMzQ1Ng"}`, /long id/],
      [`{${t},"reason":"100% from 198%2E51%2E100%2E7"}`, /IP address/],
      [`{${t},"reason":"198%252E51%252E100%252E7"}`, /IP address/],
      [`{${t},"route":"GET /sync/k7x2mq9p4zr8w3ntd6yh5q"}`, /long id/],
    ];
    for (const [line, why] of bad) expect(auditLine(line, allowed).join('; '), line).toMatch(why);
    for (const line of [`{${t},"error":"Error in Deepseek::fetch"}`, `{${t},"reason":"ReadableStreamDefaultReader1"}`, `{${t},"reason":"100% done"}`,
      `{${t},"route":"GET /keylog/entries"}`, `{${t},"route":"POST /v1/chat/completions"}`, `{${t},"reason":"at 04:00:31"}`])
      expect(auditLine(line, allowed), line).toEqual([]);
    // the logger drops the same values
    const lines: string[] = []; setLogSink((l) => lines.push(l));
    log({ event: 'e', reason: 'id Xk3_9fQ-2mZp8LwR7vYtNa', route: 'GET /sync/k7x2mq9p4zr8w3ntd6yh5q' });
    expect(JSON.parse(lines[0])).toMatchObject({ event: 'e', dropped: 2 });
    setLogSink(() => {});
  });
  it('review 110: more address and token shapes; the values r0 itself logs still pass', () => {
    const cases: [string, string, boolean][] = [
      ['reason', 'connect to 10.0.0.5.', true], ['reason', 'dead:beef::cafe', true], ['reason', 'sk_live_abcdefghijklmnopqrstu', true],
      ['reason', 'id 01hzx3k5q8m2n4p6r7s9t0v1w2', true], ['reason', 'JBSWY3DPEHPK3PXP', true], ['reason', 'user@localhost', true],
      ['reason', 'u&#64;example.com', true],
      ['error', 'Error in Deepseek::fetch', false], ['reason', 'ReadableStreamDefaultReader1', false], ['reason', 'deepseek-v4-1-flash-1214', false],
      ['event', 'sync_store_full', false], ['chain', 'eip155:84532', false], ['reason', 'x25519-mlkem768', false], ['reason', '2026-12-20T04:00', false],
      ['error', 'listen EADDRINUSE: address already in use <local address>', false], ['error', 'upstream 502 bad gateway', false],
      ['reason', 'glm-5.3-flash', false], ['route', 'GET /keylog/feed.xml', false], ['reason', 'HTTP 404 from relay', false],
    ];
    for (const [k, v, bad] of cases) expect(valueProblem(k, v) !== undefined, `${k}=${v}`).toBe(bad);
  });
});
