// Item 61: Atom feed of r0's public key log.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KeyLog } from '../src/keyLog.ts';
import { ReceiptBook } from '../src/receipts.ts';
import { setLogSink } from '../src/log.ts';
import { keyLogFeed } from '../src/keyLogFeed.ts';
import { bytesToHex, randomBytes } from '../../attest/src/bytes.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0-klfeed-'));

describe('key log feed', () => {
  setLogSink(() => {});
  it('lists entries newest first, escaped, with stable ids and the signed head', () => {
    const entries = [
      { v: 1 as const, kind: 'ohttp-key' as const, value: 'aa01', at: '2026-12-19T10:00:00Z' },
      { v: 1 as const, kind: 'engine-block' as const, value: '{"kind":"vLLM","reason":"x <y> & z"}', at: '2026-12-19T11:00:00Z', note: 'test' },
    ];
    const head = { v: 1 as const, log: 'r0-key-log' as const, size: 2, root: 'ff'.repeat(32), at: '2026-12-19T11:00:01Z', signer: '0x1', signature: '0x2' };
    const x = keyLogFeed(entries, head, { base: 'https://app.r0.computer' });
    expect(x).toMatch(/^<\?xml version="1.0" encoding="utf-8"\?>\n<feed xmlns="http:\/\/www.w3.org\/2005\/Atom">/);
    expect(x.indexOf('keylog/1</id>')).toBeLessThan(x.indexOf('keylog/0</id>'));
    expect(x).toContain('<title>Entry 1: inference software block</title>');
    expect(x).toContain('x &lt;y&gt; &amp; z');
    expect(x).not.toContain('<y>');
    expect(x).toContain(`Signed head: 2 entries, root ${'ff'.repeat(32)}`);
    expect(x).toContain('<updated>2026-12-19T11:00:00Z</updated>');
    expect(x.match(/<entry>/g)).toHaveLength(2);
    expect(keyLogFeed([], undefined, { base: 'https://x' })).toContain('<updated>1970-01-01T00:00:00.000Z</updated>');
    expect(keyLogFeed(Array.from({ length: 150 }, (_, i) => ({ ...entries[0], value: String(i) })), head, { base: 'https://x' }).match(/<entry>/g)).toHaveLength(100);
  });

  it('is served by the key log with the real entries', async () => {
    const book = new ReceiptBook(tmp(), ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32)));
    const log = new KeyLog(path.join(tmp(), 'k.json'), { address: book.signer, sign: (m: string) => book.signText(m) });
    await log.add('receipt-signer', book.signer);
    const r = await log.routes()['GET /keylog/feed.xml']({} as any);
    expect(r.headers?.['content-type']).toMatch(/application\/atom\+xml/);
    const x = new TextDecoder().decode(r.body as Uint8Array);
    expect(x).toContain(`Entry 0 of r0's public key log: receipt key, ${book.signer}`);
    expect(x).toContain('Signed head: 1 entry,');
  });
});
