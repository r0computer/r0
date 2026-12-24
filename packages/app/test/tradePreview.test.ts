// MAIN-test (1): the owner's one-device preview of mainnet swaps. Only a token whose SHA-256 the gateway publishes
// turns it on; it is taken out of the address bar; "off" removes it; a config without the hash ends it.
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { takePreviewLink, withPreview } from '../src/lib/tradePreview.ts';

const TOKEN = 'k3T9wq_-Zx81mNpq2rStUvWxYz0123456789abcdE';
const H = createHash('sha256').update(TOKEN).digest('hex');
const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m }; };
const base: any = { mode: 'live', models: [] };

describe('MAIN-test owner preview of mainnet swaps', () => {
  it('a matching token turns mainnet swaps on for this device; the link is cleared from the address bar', () => {
    const st = mem(); let cleared = 0;
    expect(takePreviewLink({ hash: `#/trade-preview/${TOKEN}` }, st, () => { cleared++; })).toBe('stored');
    expect(cleared).toBe(1);
    const c = { ...base, tradePreview: H };
    const x = withPreview(c, st);
    expect(x.tradeMainnet).toBe(true); expect(x.tradePreviewOn).toBe(true);
    expect(withPreview(c, st)).toBe(x); // same object for the same config
    expect(c.tradeMainnet).toBeUndefined(); // the gateway's config is not changed
  });
  it('a wrong token, no hash in the config, or a bad hash: nothing changes', () => {
    const st = mem();
    takePreviewLink({ hash: '#/trade-preview/wrongwrongwrongwrongwrong' }, st, () => {});
    const c = { ...base, tradePreview: H };
    expect(withPreview(c, st)).toBe(c);
    takePreviewLink({ hash: `#/trade-preview/${TOKEN}` }, st, () => {});
    expect(withPreview(base, st)).toBe(base); // the owner removed the token on the server: the preview ends
    expect(withPreview({ ...base, tradePreview: 'zz' }, st).tradeMainnet).toBeUndefined();
  });
  it('off removes it; other addresses are left alone; open trades (TRADE GO) need no preview', () => {
    const st = mem(); let cleared = 0;
    takePreviewLink({ hash: `#/trade-preview/${TOKEN}` }, st, () => {});
    expect(takePreviewLink({ hash: '#/trade-preview/off' }, st, () => { cleared++; })).toBe('removed');
    expect(cleared).toBe(1);
    expect(withPreview({ ...base, tradePreview: H }, st).tradeMainnet).toBeUndefined();
    for (const h of ['#/', '#/verify', '#/trade-preview/', '#/trade-preview/short', `#/trade-preview/${TOKEN}<x>`]) expect(takePreviewLink({ hash: h }, st, () => { cleared++; })).toBeUndefined();
    expect(cleared).toBe(1);
    const open = { ...base, tradeMainnet: true, tradePreview: H };
    expect(withPreview(open, st)).toBe(open);
  });
});
