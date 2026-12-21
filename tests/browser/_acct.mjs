// U-acctmenu: the side menu's links live in the account menu (the row pinned at the bottom of the side menu). Tests
// reach them through here: opens the side menu on phones and the account menu if needed, then picks the item.

/** Click an account-menu item by its name (string = exact, or RegExp). */
export async function acctItem(p, name) {
  const menuBtn = p.getByRole('button', { name: 'Menu', exact: true });
  if (await menuBtn.isVisible().catch(() => false) && !(await p.locator('.drawer.open').count())) { await menuBtn.click(); await p.waitForTimeout(250); }
  if (!(await p.locator('.acct-menu').count())) await p.locator('.acct-row').click();
  const item = p.locator('.acct-menu').getByRole('menuitem', typeof name === 'string' ? { name, exact: true } : { name });
  await item.first().click();
}

/** The balance the account row shows (it is in the side menu: on phones that may be closed, so read the attribute). */
export async function acctCredits(p) {
  const v = await p.locator('.acct-row').getAttribute('data-credits');
  return Number(v);
}

/** Wait until the balance is within { min, max } (either may be left out; eq for an exact number). */
export async function waitCredits(p, { min = -Infinity, max = Infinity, eq } = {}, timeout = 30000) {
  if (eq !== undefined) { min = eq; max = eq; }
  await p.waitForFunction(([lo, hi]) => {
    const v = Number(document.querySelector('.acct-row')?.getAttribute('data-credits'));
    return Number.isFinite(v) && v >= lo && v <= hi;
  }, [min === -Infinity ? -1e18 : min, max === Infinity ? 1e18 : max], { timeout });
}
