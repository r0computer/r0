// P4b (production, no message sent): a fresh device-key vault is moved to a (virtual) passkey from Account; after a
// reload the passkey unlocks it. Throwaway browser profile.
// usage: node tests/browser/prod-passkey.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
import { acctItem, accountPage } from './_acct.mjs';
const [url = 'https://app.r0.computer/', out = '/tmp/r0-prod-passkey'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const cdp = await ctx.newCDPSession(p);
await cdp.send('WebAuthn.enable');
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
const fail = async (m) => { console.log(JSON.stringify({ ok: false, m, errors })); await b.close(); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock|Device key only/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('.model-btn').waitFor({ timeout: 30000 });
await p.getByRole('button', { name: 'Menu', exact: true }).click();
await accountPage(p, 'Lock');
await p.getByText('Locked with a key kept on this device').waitFor({ timeout: 10000 });
await p.getByRole('button', { name: 'Lock with a passkey instead' }).click();
await p.getByText('Done: your history is now locked with the passkey.').waitFor({ timeout: 60000 });
await p.screenshot({ path: `${out}/account-passkey-mobile.png`, caret: 'initial' });
await p.reload();
await p.getByRole('button', { name: /Unlock/i }).first().click();
await p.locator('.model-btn').waitFor({ timeout: 30000 });
if (errors.length) await fail('page errors');
console.log(JSON.stringify({ ok: true, moved: true, unlockedAfterReload: true }));
await b.close();
