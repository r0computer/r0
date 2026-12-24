import { describe, it, expect } from 'vitest';
import { isLoadError } from '../src/lib/stale.ts';

describe('SA-staletab: failed on-demand loads', () => {
  it('recognises each browser wording', () => {
    for (const m of [
      'Failed to fetch dynamically imported module: https://app.r0.computer/assets/LaunchPlan-abc.js', // Chromium
      'Importing a module script failed.', // Safari
      'error loading dynamically imported module: https://app.r0.computer/assets/x.js', // Firefox
      'Unable to preload CSS for /assets/x.css', // Vite preload helper
      'Failed to load module script: Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "text/html".',
    ]) expect(isLoadError(new TypeError(m)), m).toBe(true);
  });
  it('does not take other failures for one', () => {
    for (const m of ['Failed to fetch', 'Network error', 'StorageFull', '']) expect(isLoadError(new Error(m)), m).toBe(false);
    expect(isLoadError(undefined)).toBe(false);
  });
});
