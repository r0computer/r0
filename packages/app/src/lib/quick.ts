// U-effort: "Quick" asks the model to think less before it answers. A choice of this device for every chat, used with
// models whose provider lists a low thinking level. It travels only inside the sealed body, so r0 is not told.
const KEY = 'r0-quick';

export function quickOn(): boolean { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } }
export function setQuickOn(on: boolean): void {
  try { if (on) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch { /* storage blocked */ }
}

/** The level to send. The list comes from the gateway, so only the two known values are passed on: anything else
 *  could mark one user's requests. */
// U-effort3: Tinfoil (ehbp) and NEAR (near-v4, the default) models the gateway marks; Chutes took about a minute longer at
// "low" in the live test, so it is never sent there.
export function effortFor(m: { quick?: string; e2ee?: string }, on = quickOn()): 'none' | 'low' | undefined {
  return on && m.e2ee !== 'chutes-v1' && (m.quick === 'none' || m.quick === 'low') ? m.quick : undefined;
}
