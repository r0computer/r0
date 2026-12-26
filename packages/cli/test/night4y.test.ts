// NIGHT-4y: chat requests in the wrong shape are answered with which message, what it had and the right form; a top-level
// system field (Anthropic's form) and a max_tokens that is not a number are refused instead of silently dropped.
import { describe, it, expect } from 'vitest';
import { agentHandler, cleanMessages } from '../src/agent.ts';

const h = agentHandler({ api: 'http://gw/api', fetchImpl: (async () => { throw new Error('no network in this test'); }) as any });
const post = async (b: unknown) => { const r = await h(new Request('http://localhost/v1/chat/completions', { method: 'POST', body: JSON.stringify(b) })); return { status: r.status, m: (await r.json()).error?.message as string }; };
const hi = [{ role: 'user', content: 'hi' }];

describe('NIGHT-4y: messages in the wrong shape', () => {
  it('names the shape of messages', () => {
    expect(cleanMessages(undefined)).toBe('messages is missing: give a list such as [{ "role": "user", "content": "Hello" }]');
    expect(cleanMessages('hello')).toBe('messages is a text, not a list: give [{ "role": "user", "content": "hello" }]');
    expect(cleanMessages('say "x"')).toBe('messages is a text, not a list: give [{ "role": "user", "content": "say \\"x\\"" }]');
    expect(cleanMessages({ role: 'user', content: 'hi' })).toMatch(/^messages is one object, not a list: put the message in \[ \]/);
    expect(cleanMessages([])).toBe('messages is empty: give at least one, such as [{ "role": "user", "content": "Hello" }]');
  });
  it('names the message and what it had', () => {
    expect(cleanMessages([...hi, { role: 'human', content: 'x' }])).toBe('messages[1] has role "human": use system, user, assistant or tool (here probably "user")');
    expect(cleanMessages([{ role: 'model', content: 'x' }])).toMatch(/\(here probably "assistant"\)$/);
    expect(cleanMessages([{ role: 'User', content: 'x' }])).toMatch(/^messages\[0\] has role "User": .*\(here probably "user"\)$/);
    expect(cleanMessages([{ content: 'x' }])).toBe('messages[0] has no role: use system, user, assistant or tool');
    expect(cleanMessages(['hi'])).toMatch(/^messages\[0\] is a string: each message is an object/);
    expect(cleanMessages([{ role: 'user', text: 'hi' }])).toBe('messages[0] has no content (it has "text", which is not read): content must be a text, or a list of parts such as [{ "type": "text", "text": "Hello" }]');
    expect(cleanMessages([{ role: 'user', parts: [{ text: 'hi' }] }])).toMatch(/^messages\[0\] has no content \(it has "parts"/);
    expect(cleanMessages([{ role: 'user', content: 5 }])).toMatch(/^messages\[0\] has content that is a number: /);
    expect(cleanMessages(hi)).toEqual(hi);
  });
  it('system field and max_tokens are refused with the reason, before anything is sent', async () => {
    expect(await post({ messages: hi, system: 'be brief' })).toEqual({ status: 400, m: 'system is not a field of a chat request here (that is the Anthropic API\'s form), so the instructions would be left out: put them first in messages, as { "role": "system", "content": "..." }' });
    expect(await post({ messages: hi, max_tokens: '100' })).toEqual({ status: 400, m: 'max_tokens must be a whole number above 0 (it is "100"), or left out' });
    expect((await post({ messages: hi, max_completion_tokens: 0 })).m).toMatch(/^max_completion_tokens must be a whole number above 0 \(it is 0\)/);
    expect((await post({ messages: 'hi' })).m).toMatch(/^messages is a text, not a list/);
    // null is "left out", as OpenAI's clients send it
    expect((await post({ messages: hi, system: null, max_tokens: null })).m).not.toMatch(/system|max_tokens/);
  });
});
