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

// U-speed: "Quick for short questions". Measured on 2026-12-23 (research/u-speed.md): asking for less thinking made
// Kimi K3.1 Pro answer a short question about 3 s sooner (and GLM 5.3 Flash about 9 s in U-effort3), while DeepSeek
// V4.1 Flash already thinks briefly and Qwen thought more. So the gateway marks only the models where it measured
// faster (quickAuto), and the device asks for less thinking only for a short question without files. A device
// setting, on unless the user turns it off; the answer says when it was used. Travels only inside the sealed body.
const AUTO_KEY = 'r0-quick-auto'; // '0': off

export function autoQuickOn(): boolean { try { return localStorage.getItem(AUTO_KEY) !== '0'; } catch { return true; } }
export function setAutoQuickOn(on: boolean): void {
  try { if (on) localStorage.removeItem(AUTO_KEY); else localStorage.setItem(AUTO_KEY, '0'); } catch { /* storage blocked */ }
}

/** A short question: at most 25 words and 240 characters, no code block. */
export function shortQuestion(text: string): boolean {
  const t = text.trim();
  return !!t && t.length <= 240 && !t.includes('```') && t.split(/\s+/).length <= 25;
}

/** The thinking level to send and whether it was chosen automatically. Quick (always) wins; otherwise a short
 *  question without files to a model marked quickAuto gets the model's low level. */
export function effortOf(m: { quick?: string; e2ee?: string; quickAuto?: boolean }, last: { text: string; files: number }, on = quickOn(), auto = autoQuickOn()): { effort?: 'none' | 'low'; auto?: true } {
  const always = effortFor(m, on);
  if (always) return { effort: always };
  const low = effortFor(m, true);
  return low && auto && m.quickAuto && !last.files && shortQuestion(last.text) ? { effort: low, auto: true } : {};
}
