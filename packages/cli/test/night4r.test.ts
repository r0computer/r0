// NIGHT-4r: a Next.js page that imports the SDK builds. The browser file held x402's server side (through
// '@x402/core/http'), whose import('@x402/paywall') Turbopack cannot resolve. The two header helpers are now the SDK's
// own, with the same encoding as x402's.
import { describe, it, expect } from 'vitest';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import * as x402http from '@x402/core/http';
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader } from '../src/payDeps.ts';

const src = path.join(__dirname, '../src');
const noNode = { name: 'no-node', setup(b: any) { b.onResolve({ filter: /^node:/ }, (a: any) => ({ path: a.path, namespace: 'no-node' })); b.onLoad({ filter: /.*/, namespace: 'no-node' }, () => ({ contents: 'module.exports = {}', loader: 'js' })); } };

describe('NIGHT-4r: the browser file builds in Next.js', () => {
  it('has no import() a bundler cannot resolve, and no x402 server code', async () => {
    const r = await build({ write: false, entryPoints: [path.join(src, 'browser.ts')], outfile: '/tmp/r0-night4r.mjs', bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, plugins: [noNode], logLevel: 'error' });
    const out = r.outputFiles[0].text;
    expect(out).not.toContain('@x402/paywall');
    expect(out).not.toContain('x402HTTPResourceServer');
    for (const f of fs.readdirSync(src).filter((f) => f.endsWith('.ts') && f !== 'r0.ts' && f !== 'demoAgent.ts'))
      expect(fs.readFileSync(path.join(src, f), 'utf8').replace(/^\s*\/\/.*$/gm, ''), f).not.toMatch(/from '@x402\/core\/http'/);
  }, 120_000);
  it('the header helpers match x402 both ways, also for non-ASCII text, and refuse what x402 refuses', () => {
    const payload = { x402Version: 2, payload: { signature: '0xab', note: 'Zürich – 東京' }, accepted: { scheme: 'exact', network: 'eip155:84532' } };
    expect(encodePaymentSignatureHeader(payload)).toBe(x402http.encodePaymentSignatureHeader(payload as any));
    const req = Buffer.from(JSON.stringify({ x402Version: 2, accepts: [{ scheme: 'exact', note: 'é' }] }), 'utf8').toString('base64');
    expect(decodePaymentRequiredHeader(req)).toEqual(x402http.decodePaymentRequiredHeader(req));
    for (const bad of ['not base64!', Buffer.from('[1,2]').toString('base64'), Buffer.from('null').toString('base64')]) {
      expect(() => decodePaymentRequiredHeader(bad)).toThrow(); expect(() => x402http.decodePaymentRequiredHeader(bad)).toThrow();
    }
  });
});
