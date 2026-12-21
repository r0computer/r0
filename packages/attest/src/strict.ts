// Strict mode, one rule for the app and the command line (item 93): a verification may be used only when its result
// is "verified", meaning every check passed and none failed or warned (checks that do not apply may be skipped).
// No library imports, so the UI can use it.
export interface StrictInput { state: string; checks: { id: string; status: string; label?: string }[] }

/** Why strict mode refuses this verification (short, for a sentence), or undefined when it may be used. */
export function strictReason(v: StrictInput): string | undefined {
  if (v.state === 'verified' && !v.checks.some((c) => c.status === 'fail' || c.status === 'warn')) return undefined;
  const bad = v.checks.find((c) => c.status === 'fail') ?? v.checks.find((c) => c.status === 'warn');
  return v.state === 'demo' ? 'this is a simulated (demo) enclave' : bad ? `${(bad.label ?? bad.id).replace(/\.$/, '')}: ${bad.status === 'fail' ? 'failed' : 'warning'}` : `result was ${v.state}`;
}
