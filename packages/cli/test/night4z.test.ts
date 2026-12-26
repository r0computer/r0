// NIGHT-4z: a misspelled request field is named instead of ignored; tools in other APIs' forms are named with the form here.
import { describe, it, expect } from 'vitest';
import { agentHandler, misspelledField } from '../src/agent.ts';
import { readTools } from '../../attest/src/toolCalls.ts';

const h = agentHandler({ api: 'http://gw/api', fetchImpl: (async () => { throw new Error('no network in this test'); }) as any });
const post = async (b: unknown) => { const r = await h(new Request('http://localhost/v1/chat/completions', { method: 'POST', body: JSON.stringify(b) })); return { status: r.status, m: (await r.json()).error?.message as string }; };
const hi = [{ role: 'user', content: 'hi' }];

describe('NIGHT-4z: misspelled fields', () => {
  it('near misses and camelCase are named; other servers\' fields and unknown ones pass', () => {
    expect(misspelledField(['model', 'temprature'])).toEqual(['temprature', 'temperature']);
    expect(misspelledField(['maxTokens'])).toEqual(['maxTokens', 'max_tokens']);
    expect(misspelledField(['max_token'])).toEqual(['max_token', 'max_tokens']);
    expect(misspelledField(['topP'])).toEqual(['topP', 'top_p']);
    expect(misspelledField(['tool'])).toEqual(['tool', 'tools']);
    expect(misspelledField(['response-format'])).toEqual(['response-format', 'response_format']);
    expect(misspelledField(['messages', 'model', 'stream', 'seed', 'store', 'metadata', 'top_k', 'min_p', 'repetition_penalty', 'models', 'provider', 'x_custom', 'n'])).toBeUndefined();
  });
  it('refused with the reason before anything is sent', async () => {
    expect(await post({ messages: hi, temprature: 0.1 })).toEqual({ status: 400, m: 'temprature is not a field r0 reads, so it would be ignored: did you mean temperature?' });
    expect((await post({ messages: hi, top_k: 40 })).m).not.toMatch(/did you mean/);
  });
});

describe('NIGHT-4z: tools in other forms', () => {
  const form = (n: string) => `{ "type": "function", "function": { "name": "${n}", "description": "...", "parameters": { "type": "object", "properties": { ... } } } }`;
  it('Anthropic and Responses API forms are named', () => {
    expect(readTools([{ name: 'get', description: 'd', input_schema: { type: 'object' } }])).toBe(`tools[0] is in the Anthropic API's form (name and input_schema at the top); here each tool is ${form('get')}`);
    expect(readTools([{ type: 'function', function: { name: 'a' } }, { type: 'function', name: 'b', parameters: {} }])).toBe(`tools[1] has its name outside "function" (the form of OpenAI's Responses API); chat completions take ${form('b')}`);
    expect(readTools([{ type: 'function', function: { name: 'get weather' } }])).toBe('tools[0]: the name "get weather" may have only letters, digits, _ and - (at most 64)');
    expect(readTools([{ type: 'x' }])).toBe(`tools[0] needs type "function" and a function with a name (letters, digits, _ and -, at most 64), such as ${form('get_weather')}`);
    expect(readTools([{ type: 'function', function: { name: 'ok', parameters: { type: 'object' } } }])).toEqual([{ type: 'function', function: { name: 'ok', parameters: { type: 'object' } } }]);
  });
});
