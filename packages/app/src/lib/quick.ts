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

// U-speed2: "Short thinking" by default. Measured on 2026-12-23 (research/u-speed.md): with the model's least thinking
// level, a simple question got its first answer word 1-5 s sooner on every model the gateway marks (quickAuto), with an
// answer of the same length. So the device asks for that level on every message to those models, unless the user
// asks this one message to think longer (the switch under the message box, or "Think longer" on an answer) or turns
// the default off in Settings. Hard questions (maths, code, long plans) can be weaker without thinking: that is what
// the switch is for. Travels only inside the sealed body, so r0 is not told.
const AUTO_KEY = 'r0-quick-auto'; // '0': off (the key of U-speed's "Quick for short questions", now for every message)

export function autoQuickOn(): boolean { try { return localStorage.getItem(AUTO_KEY) !== '0'; } catch { return true; } }
export function setAutoQuickOn(on: boolean): void {
  try { if (on) localStorage.removeItem(AUTO_KEY); else localStorage.setItem(AUTO_KEY, '0'); } catch { /* storage blocked */ }
}

/** Short thinking applies to this model by default (the gateway measured it faster, and the setting is on). */
export function shortByDefault(m: { quick?: string; e2ee?: string; quickAuto?: boolean } | undefined, auto = autoQuickOn()): boolean {
  return !!m && auto && !!m.quickAuto && !!effortFor(m, true);
}

/** The thinking level to send and whether it was the default. "Think longer" (this message) sends no level, so the
 *  model thinks as long as it wants; otherwise Quick (always, for models without the default) or the default. */
export function effortOf(m: { quick?: string; e2ee?: string; quickAuto?: boolean }, o: { longer?: boolean } = {}, on = quickOn(), auto = autoQuickOn()): { effort?: 'none' | 'low'; auto?: true } {
  if (o.longer) return {};
  if (shortByDefault(m, auto)) return { effort: effortFor(m, true), auto: true };
  const always = effortFor(m, on);
  return always ? { effort: always } : {};
}
