// U-composer: the disappearing timer is one pill that opens a menu. setTtl(p, '1h' | '1d' | '1w' | null)
const LABEL = { null: 'Off', '1h': '1 hour', '1d': '1 day', '1w': '1 week' };
export async function setTtl(p, ttl) {
  await p.locator('.ttl-pill').click();
  await p.getByRole('menuitemradio', { name: LABEL[String(ttl)] }).click();
  await p.locator('.ttl-menu').waitFor({ state: 'detached' });
}
export const ttlText = (p) => p.locator('.ttl-pill').innerText();
