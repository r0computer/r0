// U-select: the app's own dropdown. pickOption(p, '#persona-sel', 'Concise'); optionLabels(p, '#persona-sel')
export async function pickOption(p, sel, label) {
  await p.locator(sel).click();
  await p.locator('.sel-pop [role="option"]', { hasText: label }).first().click();
  await p.locator('.sel-pop').waitFor({ state: 'detached' });
}
export async function optionLabels(p, sel) {
  await p.locator(sel).click();
  const all = await p.locator('.sel-pop [role="option"]').allInnerTexts();
  await p.keyboard.press('Escape');
  await p.locator('.sel-pop').waitFor({ state: 'detached' });
  return all.map((t) => t.trim());
}
