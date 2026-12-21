import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { drop, dropAll, keep, keptFor } from '../src/lib/unfinished.ts';

it('U-unfinished: kept until dropped, and what an entry holds is freed once', () => {
  let freed = 0;
  keep('persona', { name: 'a' }); keep('images:1', [1], () => { freed++; });
  expect(keptFor('persona')).toEqual({ name: 'a' });
  drop('images:1'); drop('images:1');
  expect(freed).toBe(1);
  keep('images:2', [1], () => { freed++; });
  dropAll();
  expect(freed).toBe(2);
  expect(keptFor('persona')).toBeUndefined();
  expect(keptFor('images:2')).toBeUndefined();
});
it('U-unfinished: every lock and wipe drops it, as it drops the search copy of the chats', () => {
  for (const f of ['ui/App.tsx', 'lib/panic.ts']) {
    const s = readFileSync(new URL('../src/' + f, import.meta.url), 'utf8');
    const drops = s.match(/dropSearchCache\(\);/g)!.length;
    expect(s.match(/dropSearchCache\(\); dropAll\(\);/g)?.length, f).toBe(drops);
  }
});
