// U-unreached: a check that could not run is not a failed enclave: said so, kept in the list, tried again, never sent to.
import { describe, it, expect } from 'vitest';
import { onlyUnreached, pickerModels, pickable, verifyAll } from '../src/lib/verify.ts';
import { checkRank } from '../src/lib/sameModel.ts';
import { hwBadge, canPick } from '../src/ui/ModelPicker.tsx';

const v = (state: string, fails: string[] = [], extra: any = {}) => ({ state, checks: fails.map((id) => ({ id, status: 'fail', label: id, by: 'x' })), ...extra }) as any;

describe('checks that could not run', () => {
  it('only when every failed check lacked its own data; any real failure stays a failure', () => {
    expect(onlyUnreached(v('failed', ['intel']), new Set(['intel']))).toBe(true);
    expect(onlyUnreached(v('failed', ['intel', 'code']), new Set(['intel']))).toBe(true);
    expect(onlyUnreached(v('failed', ['amd']), new Set(['amd']))).toBe(true);
    expect(onlyUnreached(v('failed', ['intel']), new Set())).toBe(false);
    expect(onlyUnreached(v('failed', ['code']), new Set(['intel']))).toBe(false);
    for (const real of ['debug', 'fresh', 'binding', 'compose', 'keylog', 'witness', 'gpu']) expect(onlyUnreached(v('failed', ['intel', real]), new Set(['intel'])), real).toBe(false);
    expect(onlyUnreached(v('degraded'), new Set(['intel']))).toBe(false);
  });
  it('the model stays listed as "Not checked yet"; a real failure is hidden and counted', () => {
    const vm = { a: v('failed', ['reach'], { unreached: true }), b: v('failed', ['debug']) };
    expect(pickerModels([{ id: 'a' }, { id: 'b' }, { id: 'c' }], vm, 'c')).toEqual({ shown: [{ id: 'a' }, { id: 'c' }], hidden: 1 });
    expect(hwBadge(vm.a, undefined, 'x').text).toBe('Not checked yet');
    expect(hwBadge(vm.b, undefined, 'x').text).toBe('Not verified');
    expect(pickable(vm.a)).toBe(false); // never good enough to send
    expect(canPick(vm.a, undefined, '2026-12-21')).toBe(true); // choosing it runs a new check
    expect(canPick(vm.a)).toBe(false);
    expect(canPick(vm.b, undefined, '2026-12-21')).toBe(false);
    expect(checkRank(vm.a, undefined, 'x')).toBe(4);
    expect(checkRank(vm.b, undefined, 'x')).toBe(9);
  });
  it('unreached rows are tried once more, failed ones are not', async () => {
    const seen: string[] = [];
    const run = async (_c: any, id: string) => { seen.push(id); return id === 'bad' ? v('failed', ['debug']) : id === 'busy' && seen.filter((x) => x === 'busy').length === 1 ? v('failed', ['reach'], { unreached: true }) : id === 'down' ? v('failed', ['reach'], { unreached: true }) : v('verified'); };
    const left = await verifyAll({} as any, ['ok', 'busy', 'bad', 'down'], () => {}, undefined, run, 1);
    expect(left).toBe(1);
    expect(seen.sort()).toEqual(['bad', 'busy', 'busy', 'down', 'down', 'ok']);
  });
});
