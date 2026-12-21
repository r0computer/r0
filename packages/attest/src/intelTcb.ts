// Intel's verdict on a TDX platform, in plain words: TCB status, which TCB evaluation data (Intel's security update
// round) it is based on, and the Intel security advisories that apply. No library imports, so the UI can use it.
import type { IntelTcb } from './types.ts';

const SA = /^INTEL-SA-\d{5}$/;

/** Link to Intel's page for an advisory id, or undefined for anything that is not one. */
export function advisoryUrl(id: string): string | undefined {
  return SA.test(id) ? `https://www.intel.com/content/www/us/en/security-center/advisory/${id.toLowerCase()}.html` : undefined;
}

export function advisoryLinks(ids: string[]): { text: string; href: string }[] {
  return [...new Set(ids)].flatMap((id) => { const href = advisoryUrl(id); return href ? [{ text: id, href }] : []; });
}

/** TCB evaluation number from Intel's signed TCB info (only call after the collateral verified). The TCB info's
 *  issueDate is left out on purpose: Intel re-signs the same evaluation about daily, so that date says nothing about
 *  how recent the evaluation is. */
export function tcbEvaluation(collateral: unknown): { evaluation?: number } {
  try {
    const raw = (collateral as any)?.tcb_info;
    const ti = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const n = ti?.tcbEvaluationDataNumber;
    return Number.isInteger(n) && n >= 0 && n < 1e6 ? { evaluation: n } : {};
  } catch { return {}; }
}

/** "TCB status UpToDate; Intel TCB evaluation 20; advisories INTEL-SA-01397, INTEL-SA-01436" */
export function describeIntelTcb(t: IntelTcb): string {
  const ev = t.evaluation !== undefined ? `; Intel TCB evaluation ${t.evaluation}` : '';
  const adv = t.advisories.length ? `; advisories ${t.advisories.join(', ')}` : '; no Intel advisories apply';
  return `TCB status ${t.status}${ev}${adv}`;
}

/** The comparable fact for the change feed. */
export function intelFact(t: IntelTcb): string {
  return `${t.status}${t.evaluation !== undefined ? `, evaluation ${t.evaluation}` : ''}, advisories ${t.advisories.length ? [...t.advisories].sort().join(' ') : 'none'}`;
}
