// S1-terms: every Shielded model points to its maker's usage policy; accepting is asked once on this device.
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { policyFor, policyAccepted, acceptPolicy, forgetPolicy } from '../src/lib/shieldPolicy.ts';

const store = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };

/** The gateway's whole Shielded list (id, family), read from its source. */
function shieldedList(): { id: string; family: string }[] {
  const src = fs.readFileSync(path.join(__dirname, '../../gateway/src/shielded.ts'), 'utf8');
  return [...src.matchAll(/\{ id: '([^']+)', name: '[^']*', family: '([^']+)'/g)].map((m) => ({ id: 'shielded/' + m[1], family: m[2] })).filter((m) => m.family !== 'Demo');
}

describe('S1-terms usage policy', () => {
  beforeEach(() => store.clear());
  it('the big makers link to their own policy; Llama to its version', () => {
    expect(policyFor({ id: 'shielded/anthropic/claude-opus-5.5', family: 'Anthropic' })).toEqual({ url: 'https://www.anthropic.com/legal/aup', label: "Anthropic's usage policy" });
    expect(policyFor({ id: 'shielded/openai/gpt-5.5', family: 'OpenAI' }).url).toBe('https://openai.com/policies/usage-policies/');
    expect(policyFor({ id: 'shielded/meta-llama/llama-4-scout', family: 'Meta' })).toEqual({ url: 'https://www.llama.com/llama4/use-policy/', label: "Meta's Llama 4 use policy" });
    expect(policyFor({ id: 'shielded/meta-llama/llama-3.1-8b-instruct', family: 'Meta' })).toEqual({ url: 'https://www.llama.com/llama3_1/use-policy/', label: "Meta's Llama 3.1 use policy" });
    expect(policyFor({ id: 'shielded/meta-llama/llama-3.2-3b-instruct', family: 'Meta' }).url).toBe('https://www.llama.com/llama3_2/use-policy/');
  });
  it('others link to the model page that names maker and licence; every listed model gets an https link', () => {
    expect(policyFor({ id: 'shielded/qwen/qwen4-max', family: 'Qwen' })).toEqual({ url: 'https://openrouter.ai/qwen/qwen4-max', label: "the model's page (maker and licence)" });
    const all = shieldedList();
    expect(all.length).toBeGreaterThan(100);
    for (const m of all) { const p = policyFor(m); expect(p.url, m.id).toMatch(/^https:\/\/[a-z0-9.-]+\/[\w./%-]*$/); expect(p.label).not.toMatch(/undefined/); }
    // only fixed public pages: the link carries nothing about the user or the chat
    expect(new Set(all.map((m) => new URL(policyFor(m).url).search)).size).toBe(1);
  });
  it('accepted once on this device, and can be forgotten', () => {
    expect(policyAccepted()).toBe(false);
    acceptPolicy(); expect(policyAccepted()).toBe(true);
    forgetPolicy(); expect(policyAccepted()).toBe(false);
  });
});
