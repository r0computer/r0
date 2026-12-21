// Item 125: RFC 9458 Appendix A, the standard's own complete example, run through r0's plain (non-chunked) OHTTP
// code: the gateway side opens the RFC's encapsulated request and, given the RFC's response nonce, produces the
// RFC's encapsulated response byte for byte. Values copied from https://www.rfc-editor.org/rfc/rfc9458.txt.
import { describe, it, expect, vi } from 'vitest';
import { CipherSuite, DhkemX25519HkdfSha256, HkdfSha256, Aes128Gcm } from '@hpke/core';
import { decapsulateRequest, parseKeyConfig, KEM_X25519 } from '../src/ohttp.ts';
import { decodeRequest, decodeResponse } from '../src/bhttp.ts';
import { hexToBytes, bytesToHex } from '../src/bytes.ts';

const SK = '3c168975674b2fa8e465970b79c8dcf09f1c741626480bd4c6162fc5b6a98e1a';
const CONFIG = '01002031e1f05a740102115220e9af918f738674aec95f54db6e04eb705aae8e79815500080001000100010003';
const BHTTP_REQ = '00034745540568747470730b6578616d706c652e636f6d012f';
const ENC_REQ = '010020000100014b28f881333e7c164ffc499ad9796f877f4e1051ee6d31bad19dec96c208b4726374e469135906992e1268c594d2a10c695d858c40a026e7965e7d86b83dd440b2c0185204b4d63525';
const BHTTP_RES = '0140c8';
const RES_NONCE = 'c789e7151fcba46158ca84b04464910d';
const ENC_RES = 'c789e7151fcba46158ca84b04464910d86f9013e404feea014e7be4a441f234f857fbd';

describe('RFC 9458 Appendix A (item 125)', () => {
  it('opens the RFC request and seals the RFC response exactly', async () => {
    const kc = parseKeyConfig(hexToBytes(CONFIG));
    expect(kc.keyId).toBe(1);
    expect(kc.kemId).toBe(KEM_X25519);
    const cs = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
    const privateKey = await cs.kem.importKey('raw', hexToBytes(SK).buffer as ArrayBuffer, false);
    const key = { keyId: 1, kemId: KEM_X25519, privateKey, publicKey: kc.publicKey, config: hexToBytes(CONFIG) };
    const srv = await decapsulateRequest(key, hexToBytes(ENC_REQ), false);
    expect(bytesToHex(srv.request)).toBe(BHTTP_REQ);
    const r = decodeRequest(srv.request);
    expect([r.method, r.scheme, r.authority, r.path]).toEqual(['GET', 'https', 'example.com', '/']);
    // the response nonce is random; give it the RFC's value
    const nonce = hexToBytes(RES_NONCE);
    const spy = vi.spyOn(crypto, 'getRandomValues').mockImplementation(((a: Uint8Array) => { a.set(nonce.subarray(0, a.length)); return a; }) as any);
    try { expect(bytesToHex(await srv.sealResponse(hexToBytes(BHTTP_RES)))).toBe(ENC_RES); } finally { spy.mockRestore(); }
    expect(decodeResponse(hexToBytes(BHTTP_RES)).status).toBe(200);
  });
  it('refuses the RFC request as chunked (different labels), so the two formats cannot be confused', async () => {
    const cs = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
    const privateKey = await cs.kem.importKey('raw', hexToBytes(SK).buffer as ArrayBuffer, false);
    const kc = parseKeyConfig(hexToBytes(CONFIG));
    await expect(decapsulateRequest({ keyId: 1, kemId: KEM_X25519, privateKey, publicKey: kc.publicKey, config: hexToBytes(CONFIG) }, hexToBytes(ENC_REQ), true)).rejects.toThrow();
  });
});
