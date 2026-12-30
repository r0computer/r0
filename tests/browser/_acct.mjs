// U-acctmenu: the side menu's links live in the account menu (the row pinned at the bottom of the side menu). Tests
// reach them through here: opens the side menu on phones and the account menu if needed, then picks the item.

/** Click an account-menu item by its name (string = exact, or RegExp). */
export async function acctItem(p, name) {
  const menuBtn = p.getByRole('button', { name: 'Menu', exact: true });
  if (await menuBtn.isVisible().catch(() => false) && !(await p.locator('.drawer.open').count())) { await menuBtn.click(); await p.waitForTimeout(250); }
  if (!(await p.locator('.acct-menu').count())) await p.locator('.acct-row').click();
  // APP-look four fixes (2): the pages stand behind "Check it yourself" and "About r0"; go back to the first level first
  const m = p.locator('.acct-menu');
  if (await m.locator('.acct-back').count()) { await m.locator('.acct-back').click(); await m.locator('[data-sub]').first().waitFor(); }
  const sub = SUBS.find(([, items]) => items.some((t) => (typeof name === 'string' ? t === name : name.test(t))));
  if (sub && !(await m.getByRole('menuitem', typeof name === 'string' ? { name, exact: true } : { name }).count())) {
    await m.locator(`[data-sub="${sub[0]}"]`).click();
    await m.locator('.acct-sub').waitFor();
  }
  const item = m.getByRole('menuitem', typeof name === 'string' ? { name, exact: true } : { name });
  await item.first().click();
}
/** Which row of the account menu opens which pages (AccountMenu.tsx). */
export const SUBS = [['checks', ['Verify a receipt', 'Verify this app', 'Status', 'Check the chain']], ['about', ['Path of a message', 'How it works', 'Build with r0', 'Intro', 'Keyboard shortcuts']]];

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

// APP-look screens2: Settings, Account and Credits show rows first; today's controls are one tap deeper. These open
// the sheet (if needed) and then the row's page. `row` is the row's name (string: starts with it, or a RegExp).
const rowRe = (row) => (typeof row === 'string' ? new RegExp('^\\s*' + row.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) : row);
async function openRow(p, sheet, row) {
  // from a clean screen: Escape closes an open sheet (also on one of its pages)
  for (let i = 0; i < 4 && await p.getByRole('dialog').count(); i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(150); }
  await acctItem(p, sheet === 'Credits' ? /^Credits/ : sheet); // the Credits item also shows the balance ("Credits 20")
  const d = p.getByRole('dialog').last();
  await d.getByRole('heading', { name: sheet, exact: true }).waitFor();
  await d.locator('.srow, .srow-name').filter({ hasText: rowRe(row) }).first().click();
  await d.locator('.spage').first().waitFor();
  return d;
}
/** Settings, then one of its rows (e.g. 'Lock', 'Back up, restore, import', 'Text size'). Returns the dialog. */
export const settingsPage = (p, row) => openRow(p, 'Settings', row);
/** Account, then 'Lock', 'Wallet' or 'Advanced'. Returns the dialog. */
export const accountPage = (p, row) => openRow(p, 'Account', row);
/** Credits, then a row ('I have a code', 'Activity', …). Returns the dialog. */
export const creditsPage = (p, row) => openRow(p, 'Credits', row);
/** The receipt's Details (the receipt must be open). */
export async function receiptDetails(p) {
  const more = p.locator('.rcpt-more').last();
  if ((await more.getAttribute('aria-expanded')) !== 'true') await more.click();
  return p.locator('.rcpt-details').last();
}
/** The check sheet (opened from the line, See how or a model's dot): its "Every check, one by one" page, which holds
 *  today's verification sheet (Re-verify now, every check) and the How-r0-knows text. */
export async function everyCheck(p) {
  const row = p.locator('.srow').filter({ hasText: /^\s*(Every check, one by one|How Shielded works)/ }).last();
  await row.waitFor({ timeout: 30000 });
  await row.click();
  await p.locator('.ck-every').last().waitFor();
}
/** APP-look screens2: on Account > Wallet without a wallet only "Create wallet" stands at first sight; the other ways
 *  are rows ("I already have a wallet": the Connect buttons; "For credits only": device and passkey wallets). Returns
 *  the button `name`, opening its row first when the button is not on screen and the row is. */
export async function walletBtn(p, name) {
  const btn = p.getByRole('button', { name, exact: true });
  if (await btn.first().isVisible().catch(() => false)) return btn;
  const row = /^Create (a wallet on this device|with a passkey)$/.test(name) ? 'For credits only' : 'I already have a wallet';
  const r = p.getByRole('dialog').last().locator('.srow').filter({ hasText: rowRe(row) });
  if (await r.count()) { await r.first().click(); await p.getByRole('dialog').last().getByRole('heading', { name: row, exact: true }).waitFor(); }
  return btn;
}
