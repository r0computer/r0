import { describe, it, expect } from 'vitest';
import { termCaps } from '../src/cli.ts';

describe('NIGHT-49c colours and line clearing follow the terminal', () => {
  it('colours and clears on a usual terminal', () => {
    expect(termCaps({ TERM: 'xterm-256color' }, true)).toEqual({ color: true, erase: true });
  });
  it('no colours with NO_COLOR (any value but empty), still clears the line', () => {
    expect(termCaps({ TERM: 'xterm', NO_COLOR: '1' }, true)).toEqual({ color: false, erase: true });
    expect(termCaps({ TERM: 'xterm', NO_COLOR: 'false' }, true)).toEqual({ color: false, erase: true });
    expect(termCaps({ TERM: 'xterm', NO_COLOR: '' }, true)).toEqual({ color: true, erase: true });
  });
  it('neither on TERM=dumb nor when the output is not a terminal', () => {
    expect(termCaps({ TERM: 'dumb' }, true)).toEqual({ color: false, erase: false });
    expect(termCaps({ TERM: 'xterm' }, false)).toEqual({ color: false, erase: false });
  });
});
