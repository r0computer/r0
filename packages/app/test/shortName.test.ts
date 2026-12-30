import { describe, it, expect } from 'vitest';
import { shortNames, shortName } from '../src/lib/shortName.ts';

// today's names (production /api/config, 29 December), Verified and Shielded
const LIVE = ['DeepSeek V4.1 Flash 1017', 'DeepSeek V4.1 Flash 1214', 'Kimi K3.1 Pro', 'Qwen 3.6 35B A3B FP8', 'Qwen 3.8 27B', 'Qwen 3 VL 30B A3B', 'gpt-oss 120B', 'Gemma 4 31B',
  'GLM 5.3', 'Inkling 2 Small', 'Llama 3.3 70B', 'Gemma 4 26B A4B', 'Qwen 3 30B A3B Instruct 2507', 'Mistral Nemo Instruct 2407', 'DeepSeek V3.2', 'Qwen 4 35B A3B', 'Qwen 3.6 27B',
  'Muse Glimmer 1.5 30B', 'Affine I 9B', 'Qwen3.8 2.4T', 'Gemma 4 26B', 'Ministral 14B', 'Ministral 8B', 'Ministral 3B', 'Gemma 3 12B', 'Gemma 3 4B', 'Gemma 3 27B', 'Mistral Small (2603)',
  'LingSante 3.1 Air (medical)', 'Command R7B (12-2024)', 'Claude Opus 5.5', 'Mistral Nemo'];

describe('short model names (APP-look correction 1)', () => {
  const m = shortNames(LIVE);
  it('leaves out size and number format', () => {
    expect(m.get('Qwen 3.6 35B A3B FP8')).toBe('Qwen 3.6 35B'); // another Qwen 3.6 (27B) is listed
    expect(shortNames(['Qwen 3.6 35B A3B FP8', 'Kimi K3.1 Pro']).get('Qwen 3.6 35B A3B FP8')).toBe('Qwen 3.6');
    expect(m.get('Kimi K3.1 Pro')).toBe('Kimi K3.1 Pro');
    expect(m.get('Qwen 3.8 27B')).toBe('Qwen 3.8');
    expect(m.get('Qwen3.8 2.4T')).toBe('Qwen3.8');
    expect(m.get('gpt-oss 120B')).toBe('gpt-oss');
    expect(m.get('Llama 3.3 70B')).toBe('Llama 3.3');
    expect(m.get('Qwen 3 VL 30B A3B')).toBe('Qwen 3 VL');
    expect(m.get('Muse Glimmer 1.5 30B')).toBe('Muse Glimmer 1.5');
  });
  it('gives back the one word that tells two models apart', () => {
    expect(m.get('Qwen 3.6 27B')).toBe('Qwen 3.6 27B');
    expect(m.get('DeepSeek V4.1 Flash 1017')).toBe('DeepSeek V4.1 Flash 1017');
    expect(m.get('DeepSeek V4.1 Flash 1214')).toBe('DeepSeek V4.1 Flash 1214');
    expect(m.get('Gemma 4 31B')).toBe('Gemma 4 31B');
    expect(m.get('Gemma 4 26B')).toBe('Gemma 4 26B');
    expect(m.get('Gemma 4 26B A4B')).toBe('Gemma 4 26B A4B');
    expect(['Ministral 14B', 'Ministral 8B', 'Ministral 3B'].map((n) => m.get(n))).toEqual(['Ministral 14B', 'Ministral 8B', 'Ministral 3B']);
    expect(m.get('Mistral Nemo Instruct 2407')).toBe('Mistral Nemo 2407'); // 'Mistral Nemo' (Shielded) is another model
  });
  it('never gives two different models the same short name, and keeps words in brackets', () => {
    const shorts = [...m.values()];
    expect(new Set(shorts).size).toBe(shorts.length);
    expect(m.get('LingSante 3.1 Air (medical)')).toBe('LingSante 3.1 Air (medical)');
    expect(m.get('Mistral Small (2603)')).toBe('Mistral Small (2603)');
    expect(m.get('Command R7B (12-2024)')).toBe('Command R7B (12-2024)');
  });
  it('the same model at two providers is one name; the first word always stays', () => {
    expect(shortNames(['GLM 5.3', 'GLM 5.3']).get('GLM 5.3')).toBe('GLM 5.3');
    expect(shortNames(['70B']).get('70B')).toBe('70B');
    expect(shortName('Qwen 3.8 27B', LIVE)).toBe('Qwen 3.8');
    expect(shortName('Not listed 9B', LIVE)).toBe('Not listed');
  });
});
