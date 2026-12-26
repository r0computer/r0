// NIGHT-4p: options brought from the OpenAI client or written in another case are named, not ignored.
import { describe, it, expect } from 'vitest';
import { R0, R0Error, optionHints } from '../src/client.ts';

const err = (o: any) => { try { new R0(o); } catch (e) { expect(e).toBeInstanceOf(R0Error); return (e as R0Error).message; } return 'no error'; };
describe('NIGHT-4p: misnamed options', () => {
  it('apiKey alone says r0 has no API keys and how to pay', () => {
    expect(err({ apiKey: 'sk-1' })).toBe('give exactly one of privateKey, wallet, code, credits, tokens or free: true. r0 has no API keys, so "apiKey" is not used: pay with privateKey (a Base Sepolia test wallet key), a credit code (code: \'r0c-...\'), or try it with free: true');
  });
  it('baseURL with a way to pay is an error, not a quiet call to app.r0.computer', () => {
    expect(err({ free: true, baseURL: 'http://localhost/api' })).toMatch(/^"baseURL" is not an option: the server address is api \(default https:\/\/app\.r0\.computer\/api/);
  });
  it('another letter case or a dash is named with the right spelling, and the key value is never repeated', () => {
    const k = 'ab'.repeat(32);
    const m = err({ privatekey: k });
    expect(m).toMatch(/"privatekey" is not an option: did you mean privateKey\?/); expect(m).not.toContain(k);
    expect(err({ free: true, relay_url: 'x' })).toMatch(/did you mean relayUrl\?/);
  });
  it('right options, and unknown ones packages pass, are fine', () => {
    expect(optionHints({ free: true, api: 'http://x/api', strict: true, model: 'm', myPackageSetting: 1 })).toBe('');
    expect(() => new R0({ free: true, fetchImpl: fetch } as any)).not.toThrow();
    expect(optionHints(undefined)).toBe('');
  });
});
