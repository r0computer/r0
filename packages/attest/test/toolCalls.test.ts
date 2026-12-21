import { describe, it, expect } from 'vitest';
import { ToolCallReader } from '../src/toolCalls.ts';

describe('ToolCallReader: the ways servers stream tool calls', () => {
  it('two calls at once, mixed pieces', () => {
    const r = new ToolCallReader();
    r.push([{ index: 0, id: 'a', function: { name: 'f', arguments: '{' } }, { index: 1, id: 'b', function: { name: 'g', arguments: '' } }]);
    r.push([{ index: 1, function: { arguments: '{}' } }]); r.push([{ index: 0, function: { arguments: '}' } }]);
    expect(r.calls().map((c) => [c.id, c.function.name, c.function.arguments])).toEqual([['a', 'f', '{}'], ['b', 'g', '{}']]);
  });
  it('no id, no index, a name repeated with every piece', () => {
    const r = new ToolCallReader();
    const d = [r.push([{ function: { name: 'f', arguments: '{"a"' } }]), r.push([{ function: { name: 'f', arguments: ':1}' } }])].flat();
    expect(r.calls()).toEqual([{ id: 'call_0', type: 'function', function: { name: 'f', arguments: '{"a":1}' } }]);
    expect(d[1]).toEqual({ index: 0, function: { arguments: ':1}' } });
  });
  it('nonsense is skipped, endless arguments are stopped', () => {
    const r = new ToolCallReader();
    expect(r.push(undefined)).toEqual([]); expect(r.push([null, 3, 'x'])).toEqual([]); expect(r.calls()).toEqual([]);
    expect(() => { for (let i = 0; i < 20; i++) r.push([{ index: 0, function: { name: 'f', arguments: 'x'.repeat(100_000) } }]); }).toThrow(/too long/);
  });
});
