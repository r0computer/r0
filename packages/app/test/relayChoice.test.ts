// PHALA-relay: which relay the app uses, the check before use, and no silent fallback.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const ORIGIN = 'https://0123abcd-8080.dstack-base-prod7.phala.network';
vi.stubEnv('VITE_R0_ENCLAVE_RELAY', ORIGIN);
const store = new Map<string, string>(), session = new Map<string, string>();
const st = (m: Map<string, string>) => ({ getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
vi.stubGlobal('localStorage', st(store));
vi.stubGlobal('sessionStorage', st(session));
const rc = await import('../src/lib/relayChoice.ts');
const { ohttp } = await import('../src/lib/api.ts');
const { cspOrigins } = await import('../vite.config.ts');

const info = { origin: ORIGIN, appContract: '0x' + 'ab'.repeat(20), chainId: 8453, owner: '0x638F3ddC0D44Eb30CBc999de1700D96Fe40195B7' };
const cfg = (e: any = info) => ({ mode: 'live', gatewayKeyConfig: '00', enclaveRelay: e } as any);
const pass = (at = Date.now()) => ({ ok: true, simulated: false, checks: [], summary: 'Enclave relay checked', at });
const fail = () => ({ ok: false, simulated: false, at: Date.now(), summary: 'The enclave relay failed its check', checks: [{ id: 'contract', label: "r0's app contract on Base allows this code", status: 'fail' as const, by: 'your device' }] });

beforeEach(() => { store.clear(); session.clear(); rc.resetRelayChoice(); });

describe('relay choice', () => {
  it('offered only when /config names exactly the origin this build allows', () => {
    expect(rc.BUILD_RELAY_ORIGIN).toBe(ORIGIN);
    expect(rc.enclaveOffered(cfg())).toEqual(info);
    expect(rc.enclaveOffered(cfg({ ...info, origin: 'https://other.example' }))).toBeUndefined();
    // PHALA-relay2: even a build made for it never uses a relay address outside phala.network
    expect(rc.enclaveOffered(cfg({ ...info, origin: 'https://relay.r0.computer' }), 'https://relay.r0.computer')).toBeUndefined();
    expect(rc.enclaveOffered(cfg(null))).toBeUndefined();
    expect(rc.enclaveOffered(cfg(), '')).toBeUndefined();
  });

  it('r0 by default; the enclave relay by default only with RELAY ON; the Settings choice wins', () => {
    expect(rc.relayPref(cfg())).toBe('r0');
    expect(rc.activeRelay(cfg())).toBe('r0');
    expect(rc.relayPref(cfg({ ...info, default: true }))).toBe('enclave');
    rc.setRelayPref('r0');
    expect(rc.activeRelay(cfg({ ...info, default: true }))).toBe('r0');
    rc.setRelayPref('enclave');
    expect(rc.activeRelay(cfg())).toBe('enclave');
    expect(rc.activeRelay(cfg({ ...info, origin: 'https://other.example' }))).toBe('r0'); // not offered: r0's, as before
  });

  it('requests go to the enclave relay and wait for its check; the check\'s own reads go through r0\'s relay', async () => {
    rc.setRelayPref('enclave');
    const o = ohttp(cfg());
    expect(o.relayUrl).toBe(ORIGIN + '/api/relay');
    expect(typeof o.beforeSend).toBe('function');
    const viaR0 = ohttp(cfg(), true, true);
    expect(viaR0.relayUrl).toBe('/api/relay');
    expect(viaR0.beforeSend).toBeUndefined();
    let n = 0;
    rc.setRelayChecker(async () => { n++; return pass(); });
    await o.beforeSend!();
    await o.beforeSend!();
    expect(n).toBe(1); // cached
  });

  it('checks again after 10 minutes', async () => {
    let n = 0;
    rc.setRelayChecker(async () => { n++; return pass(Date.now() - 11 * 60_000); });
    await rc.ensureRelay(cfg(), false);
    await rc.ensureRelay(cfg(), false);
    expect(n).toBe(2);
  });

  it('a failed check stops the send with plain words, offers r0\'s relay for this session, and never switches by itself', async () => {
    rc.setRelayPref('enclave');
    rc.setRelayChecker(async () => fail());
    const seen: unknown[] = [];
    rc.onRelayDown((e) => seen.push(e?.message));
    const e = await rc.ensureRelay(cfg(), false).catch((x) => x);
    expect(e).toBeInstanceOf(rc.RelayDown);
    expect(e.notSent).toBe(true);
    expect(e.message).toBe("The enclave relay is not answering (r0's app contract on Base allows this code: no). Nothing was sent. You can use r0's relay for this session.");
    expect(seen).toEqual([e.message]);
    expect(rc.activeRelay(cfg())).toBe('enclave'); // still the enclave relay until the user taps
    rc.useR0ThisSession();
    expect(rc.activeRelay(cfg())).toBe('r0');
    expect(ohttp(cfg()).relayUrl).toBe('/api/relay');
    expect(rc.relayPref(cfg())).toBe('enclave'); // the setting stays; only this session
  });

  it('strict mode offers no other relay', async () => {
    rc.setRelayChecker(async () => fail());
    const e = await rc.ensureRelay(cfg(), true).catch((x) => x);
    expect(e.message).toMatch(/Nothing was sent\. Strict mode does not use another relay\.$/);
  });

  it('the answer\'s panel names the relay', () => {
    expect(rc.relayLabel('enclave')).toBe('Enclave relay at Phala Cloud (r0 deploys it; its code hash is approved on Base)');
    expect(rc.relayLabel('r0')).toBe("r0's relay (r0 sees your IP address, not the message)");
  });

  it('the build CSP gets exactly the one relay origin, and only a bare https origin', () => {
    expect(cspOrigins({})).toEqual([]);
    expect(cspOrigins({ VITE_R0_ENCLAVE_RELAY: ORIGIN })).toEqual([ORIGIN]);
    expect(() => cspOrigins({ VITE_R0_ENCLAVE_RELAY: 'http://relay.example' })).toThrow(/https/);
    // PHALA-relay2: not under phala.network: the build stops
    for (const bad of ['https://relay.example', 'https://relay.r0.computer', 'https://phala.network.example.com']) expect(() => cspOrigins({ VITE_R0_ENCLAVE_RELAY: bad })).toThrow(/phala\.network/);
    expect(() => cspOrigins({ VITE_R0_ENCLAVE_RELAY: ORIGIN + '/api' })).toThrow(/origin/);
  });
});
