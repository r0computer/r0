import { describe, it, expect } from 'vitest';
import { typeAhead } from '../src/ui/Select.tsx';

describe('U-select type-ahead', () => {
  const labels = ['None', 'Concise', 'Coder', 'Pirate', 'concise copy'];
  it('finds the next label starting with the typed text, case-insensitive, wrapping around', () => {
    expect(typeAhead(labels, 'co', 0)).toBe(1);
    expect(typeAhead(labels, 'co', 1)).toBe(2);
    expect(typeAhead(labels, 'cod', 0)).toBe(2);
    expect(typeAhead(labels, 'P', 0)).toBe(3);
    expect(typeAhead(labels, 'n', 3)).toBe(0);
    expect(typeAhead(labels, 'concise c', -1)).toBe(4);
  });
  it('nothing typed or no match: -1', () => {
    expect(typeAhead(labels, '', 0)).toBe(-1);
    expect(typeAhead(labels, 'zz', 0)).toBe(-1);
  });
});
