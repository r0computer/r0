// The disappearing timer. setTtl(p, '1h' | '1d' | '1w' | null)
// APP-look: it moved behind the plus (Tools > Disappearing, a page of choices); when on, the box shows a chip
// "Gone in 1 day" with a cross. ttlText gives the chip's text, or "Off" when there is no chip.
import { openTools, tool } from './_look.mjs';
const LABEL = { null: 'Off', '1h': '1 hour', '1d': '1 day', '1w': '1 week' };
export async function setTtl(p, ttl) {
  await openTools(p);
  await tool(p, 'Disappearing');
  await p.locator('.tools').getByRole('menuitemradio', { name: LABEL[String(ttl)] }).click();
  if (await p.locator('.tools').count()) { await p.keyboard.press('Escape'); await p.locator('.tools').waitFor({ state: 'detached' }); }
}
export const ttlText = async (p) => {
  const chip = p.locator('.tool-chips .tool-chip').filter({ hasText: /^Gone in / });
  return (await chip.count()) ? (await chip.first().innerText()).trim() : 'Off';
};
