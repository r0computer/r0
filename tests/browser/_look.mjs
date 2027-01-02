// APP-look: where the controls of the old screens are in the new look, for the browser tests. A test still proves the
// same thing; only the way to a control changed (app-look/where.md).

/** The plus opens "Tools and files" (a sheet on phones, a panel above the plus on the desktop). */
export async function openTools(p) {
  const t = p.locator('.tools');
  if (await t.count()) return t;
  await p.locator('.plus').click();
  await t.waitFor();
  return t;
}

/** A row behind the plus: Web search, Think longer, Quick answers, Compare models, Persona, Wallet, Disappearing,
 *  Incognito (switches and rows), or a tile (Photo, File, Make image). */
export async function tool(p, name) {
  const t = await openTools(p);
  const row = t.locator('.tools-row, .tools-tile').filter({ has: p.locator('.tools-label, span').filter({ hasText: new RegExp(`^${name}`) }) }).first();
  await row.click();
  return row;
}

/** A switch behind the plus, set to on (true) or off (false); the panel stays open, close it with Escape. */
export async function setTool(p, name, on = true) {
  const t = await openTools(p);
  const sw = t.locator('[role=switch]').filter({ hasText: new RegExp(`^${name}`) }).first();
  if ((await sw.getAttribute('aria-checked')) !== String(on)) await sw.click();
  return sw;
}

export async function closeTools(p) {
  // Escape in a sub page (Persona, Disappearing, Compare) goes back first; press until the panel is gone
  for (let i = 0; i < 3 && (await p.locator('.tools').count()); i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(150); }
  await p.locator('.tools').waitFor({ state: 'detached' });
}

/** An answer's "More" menu (read aloud, share, print, think longer, remember, checks). */
export async function answerMore(p, msg = p.locator('.msg.assistant').last()) {
  await msg.locator('.answer-more').click();
  return p.locator('.row-menu').last();
}

/** Today's "Show checks" pill: More > Show checks. Opens the checks of that answer (no-op when they are open). */
export async function showChecks(p, msg = p.locator('.msg.assistant').last()) {
  await msg.locator('.answer-row').waitFor();
  if (await msg.locator('.vpanel').count()) return msg.locator('.vpanel');
  const m = await answerMore(p, msg);
  await m.getByRole('menuitem', { name: /Show checks/ }).click();
  await msg.locator('.vpanel').waitFor();
  return msg.locator('.vpanel');
}

/** An action of an answer that moved into More (Read aloud, Share, Print this chat, Think longer, Remember this). */
export async function moreAction(p, name, msg = p.locator('.msg.assistant').last()) {
  const m = await answerMore(p, msg);
  await m.getByRole('menuitem', { name }).click();
}

/** The own message's buttons (edit, copy) show on hover or focus: hover it first. */
export async function ownActions(p, msg = p.locator('.msg.user').last()) {
  await msg.hover();
  return msg.locator('.msg-actions');
}

/** The account menu: on a phone in the drawer (open it first), on the desktop at the foot of the side column. */
export async function accountMenu(p) {
  if (!(await p.locator('.acct-row').isVisible())) await p.getByLabel('Menu', { exact: true }).click();
  await p.locator('.acct-row').click();
  return p.locator('#acct-menu');
}

/** APP-look screens2: the Wallet sheet shows the address check with the other checks as rows below it; a row opens its
 *  page with a back arrow. This goes back to the first level if needed and opens the row `name`. */
export async function walletRow(sheet, name) {
  const back = sheet.getByRole('button', { name: 'Back', exact: true });
  if (await back.count()) { await back.click(); await sheet.locator('.srow').first().waitFor(); }
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await sheet.locator('.srow').filter({ hasText: new RegExp('^\\s*' + esc + '\\s*$') }).click();
}

/** APP-rest: the pages behind the menu (#/how, #/verify, #/integrity, #/status) show rows; today's words are in the
 *  sheet a row opens. Opens the row named `name` of the open page and returns that sheet. */
export async function pageRow(p, name) {
  await p.locator('.page-rows').getByRole('button', { name, exact: typeof name === 'string' }).click();
  const d = p.getByRole('dialog', { name });
  await d.waitFor();
  return d;
}
/** Closes the open page sheet with its X. */
export async function closeRow(p) {
  await p.getByRole('dialog').last().getByRole('button', { name: 'Close' }).click();
  await p.getByRole('dialog').last().waitFor({ state: 'detached' }).catch(() => {});
}
/** APP-look screens2: the model list has two halves, Verified and Shielded (tabs at its top; it opens on the half of the
 *  model in use). Switches the open list to `label`. */
export async function pickerHalf(p, label) {
  await p.locator('.mp-halves').getByRole('tab', { name: label, exact: true }).click();
  await p.locator('.mp-half.on', { hasText: label }).waitFor();
}
