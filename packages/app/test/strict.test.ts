import { describe, it, expect } from 'vitest';
import { strictRefusal } from '../src/lib/strict.ts';

describe('strict mode', () => {
  it('only a fully verified result may be used; skipped checks that do not apply are fine', () => {
    expect(strictRefusal({ state: 'verified', checks: [{ id: 'intel', status: 'pass' }, { id: 'operator', status: 'skip' }] })).toBeUndefined();
  });
  it('refuses a warning, a failure or a simulated enclave, and says which check', () => {
    expect(strictRefusal({ state: 'degraded', checks: [{ id: 'gpu', status: 'warn', label: 'GPUs are genuine NVIDIA confidential-computing GPUs' }] }))
      .toBe('Strict mode: not every check passed (GPUs are genuine NVIDIA confidential-computing GPUs: warning), so nothing was sent. Open the badge for details, or turn strict mode off in Settings.');
    expect(strictRefusal({ state: 'failed', checks: [{ id: 'gpu', status: 'warn' }, { id: 'intel', status: 'fail', label: 'Hardware quote is signed by Intel.' }] })).toMatch(/\(Hardware quote is signed by Intel: failed\)/);
    expect(strictRefusal({ state: 'demo', checks: [] })).toMatch(/simulated \(demo\) enclave/);
  });
});
