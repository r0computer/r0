// U-social (demo stack): the account menu (U-acctmenu) shows GitHub, X, Telegram and the $R0 text mark last, opening in a new tab without referrer.
// usage: node tests/browser/social.mjs <png path> [app url, default http://127.0.0.1:14173/]
import { chromium } from './_browser.mjs';
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': '198.18.11.' + (1 + Math.floor(Math.random() * 250)) } });
await p.goto(process.argv[3] ?? 'http://127.0.0.1:14173/');
await p.getByText(/Skip intro|Start without a lock/).first().waitFor(); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click(); await p.getByText(/Demo mode: not private/).first().waitFor();
await p.getByRole('button', { name: 'Menu', exact: true }).click(); await p.waitForTimeout(400);
await p.locator('.acct-row').click(); await p.locator('.acct-menu').waitFor();
const links = await p.locator('.acct-menu .social a').evaluateAll((as) => as.map((a) => [a.getAttribute('aria-label'), a.href, a.rel, a.target]));
await p.screenshot({ path: process.argv[2] });
console.log(JSON.stringify(links)); await b.close();
const want = [['r0 on GitHub', 'https://github.com/r0computer'], ['r0 on X', 'https://x.com/r0computer'], ['r0 on Telegram', 'https://t.me/r0_computer'], ['$R0, coming soon', 'https://r0.computer/token']];
if (JSON.stringify(links) !== JSON.stringify(want.map((w) => [...w, 'noopener noreferrer', '_blank']))) { console.error('FAIL: links differ'); process.exit(1); }
console.log('ok');
