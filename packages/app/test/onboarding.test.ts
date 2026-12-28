// Onboarding content must be short, cover every hop in order, and agree with docs/architecture.md "Who can see what".
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { HOPS, STEPS } from '../src/lib/onboarding.ts';

const arch = fs.readFileSync(path.resolve(__dirname, '../../../docs/architecture.md'), 'utf8');
// Columns: Data | Browser | Relay | Gateway | nginx | NEAR gateway TEE | NEAR model TEE | ...
function row(label: string): string[] {
  const line = arch.split('\n').find((l) => l.startsWith(`| ${label}`));
  if (!line) throw new Error('row not found: ' + label);
  return line.split('|').slice(1, -1).map((c) => c.trim().replace(/\*\*/g, '').toLowerCase());
}
const COL = { relay: 2, gateway: 3, enclave: 6 } as const;
const hop = (id: string) => HOPS.find((h) => h.id === id)!;
const says = (list: string[], re: RegExp) => list.some((t) => re.test(t));

describe('onboarding content', () => {
  it('has exactly three short screens', () => {
    expect(STEPS).toHaveLength(3);
    for (const s of STEPS) {
      expect(s.title.length).toBeLessThanOrEqual(48);
      expect(s.body.length).toBeLessThanOrEqual(260);
      expect((s.note ?? '').length).toBeLessThanOrEqual(260);
    }
  });

  it('walks device -> relay -> gateway -> enclave, each hop shown once, in order', () => {
    expect(HOPS.map((h) => h.id)).toEqual(['device', 'relay', 'gateway', 'enclave']);
    expect(STEPS.flatMap((s) => s.focus)).toEqual(['device', 'relay', 'gateway', 'enclave']);
  });

  it('agrees with the architecture table on content', () => {
    const r = row('Prompt, answer, document text');
    expect(r[COL.relay]).toMatch(/^no/);
    expect(r[COL.gateway]).toMatch(/^no/);
    expect(r[COL.enclave]).toMatch(/^yes/);
    expect(says(hop('relay').cannotSee, /words/i)).toBe(true);
    expect(says(hop('gateway').cannotSee, /words/i)).toBe(true);
    expect(says(hop('enclave').sees, /words/i)).toBe(true);
  });

  it('agrees with the architecture table on IP addresses', () => {
    const r = row('User IP address');
    expect(r[COL.relay]).toMatch(/^yes/);
    expect(r[COL.gateway]).toMatch(/^no/);
    expect(r[COL.enclave]).toMatch(/^no/);
    expect(says(hop('relay').sees, /IP address/)).toBe(true);
    expect(says(hop('gateway').cannotSee, /IP address/)).toBe(true);
    expect(says(hop('enclave').cannotSee, /IP address/)).toBe(true);
  });

  it('states that r0 runs both relay and gateway today, and that the third-party relay is not live yet', () => {
    const relayStep = STEPS.find((s) => s.focus.includes('relay'))!;
    expect(relayStep.note).toMatch(/r0 runs both/);
    expect(relayStep.note).toMatch(/soon/);
    expect(hop('relay').runBy).toMatch(/r0 today/);
  });

  it('does not overclaim what attestation proves', () => {
    expect(STEPS[2].note).toMatch(/does not prove that software has no bugs/);
  });

  it('plain English only, no banned phrases', () => {
    const all = JSON.stringify({ HOPS, STEPS });
    expect(all).not.toMatch(/[çğıöşüÇĞİÖŞÜ]/);
    expect(all).not.toMatch(/private (ai|chat)/i);
    expect(all).not.toMatch(/!/);
  });
});

describe('U-notlocal', () => {
  it('the first screen says the model runs remotely and only the history stays on the device', async () => {
    const { STEPS } = await import('../src/lib/onboarding.ts');
    expect(STEPS[0].note).toMatch(/does not run on your device: it runs on a remote server, inside that enclave/);
    expect(STEPS[0].note).toMatch(/Only your chat history stays on your device/);
  });
});

describe('REVIEW-B: the intro names the providers from the live config', async () => {
  const { enclaveRunBy } = await import('../src/lib/onboarding.ts');
  it('lists the live ones, never a demo provider, and falls back to "the model provider"', () => {
    expect(enclaveRunBy([{ id: 'near-ai', name: 'NEAR AI', status: 'live' }, { id: 'tinfoil', name: 'Tinfoil', status: 'live' }, { id: 'chutes', name: 'Chutes', status: 'live' }, { id: 'r0-demo', name: 'Demo provider', status: 'live' }, { id: 'x', name: 'X', status: 'attest-only' }]))
      .toBe('the model providers (today NEAR AI, Tinfoil and Chutes), on Intel TDX or AMD SEV-SNP machines with NVIDIA confidential GPUs');
    expect(enclaveRunBy([{ id: 'near-ai', name: 'NEAR AI', status: 'live' }])).toMatch(/^the model provider \(today NEAR AI\), on/);
    expect(enclaveRunBy(undefined)).toMatch(/^the model provider, on Intel TDX/);
  });
});
