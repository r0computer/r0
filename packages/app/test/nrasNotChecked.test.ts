// U-nraskey: a model whose GPUs NVIDIA refused to check is "Not checked yet" with NVIDIA's reason, never "Partly
// verified", stays listed, and nothing is sent to it.
import { describe, it, expect } from 'vitest';
import { notCheckedWhy, pickable, pickerModels } from '../src/lib/verify.ts';
import { hwBadge } from '../src/ui/ModelPicker.tsx';
import { stateLabel } from '../src/ui/Badge.tsx';
import { NRAS_KEY_REQUIRED } from '../../attest/src/nvidia.ts';

const refused = { state: 'failed', unreached: true, summary: `Not checked yet: ${NRAS_KEY_REQUIRED}`, checks: [{ id: 'gpu', status: 'warn', label: 'GPUs', by: 'NVIDIA NRAS', detail: `GPUs could not be checked: ${NRAS_KEY_REQUIRED}` }] } as any;
const offline = { state: 'failed', unreached: true, summary: 'Could not reach the enclave: nothing was sent', checks: [{ id: 'reach', status: 'fail', label: 'x', by: 'x' }] } as any;

describe('NVIDIA refused r0 (U-nraskey)', () => {
  it('says why in the chip, the badge and the reason; offline keeps its own words', () => {
    expect(notCheckedWhy(refused)).toBe(NRAS_KEY_REQUIRED);
    expect(notCheckedWhy(offline)).toBeUndefined();
    expect(notCheckedWhy({ ...refused, unreached: false })).toBeUndefined();
    const b = hwBadge(refused, undefined, 'x');
    expect(b.text).toBe('Not checked yet');
    expect(b.why).toContain("NVIDIA's check service refused r0");
    expect(hwBadge(offline, undefined, 'x').why).toMatch(/busy or offline/);
    expect(stateLabel(refused).text).toBe('Not checked: NVIDIA refused the GPU check');
    expect(stateLabel(offline).text).toBe('Not checked: r0 could not be reached');
  });
  it('stays listed, is never good enough to send', () => {
    expect(pickable(refused)).toBe(false);
    expect(pickerModels([{ id: 'a' }], { a: refused }, 'b')).toEqual({ shown: [{ id: 'a' }], hidden: 0 });
  });
});
