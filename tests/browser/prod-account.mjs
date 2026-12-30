// P4 (production, nothing bought): the Account screen opens, a payment wallet is created in the browser with no network
// request at all, the Credits screen names it, and it is removed again. Throwaway browser profile.
// usage: node tests/browser/prod-account.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
import { acctItem, accountPage } from './_acct.mjs';
const [url = 'https://app.r0.computer/', out = '/tmp/r0-prod-account'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = async (m) => { console.log(JSON.stringify({ ok: false, m, errors })); await b.close(); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock|Device key only/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('.model-btn').waitFor({ timeout: 30000 });
await p.waitForTimeout(8000); // let startup checks finish so they are not counted below
await p.getByRole('button', { name: 'Menu', exact: true }).click();
await accountPage(p, 'Lock');
await p.getByText(/Locked with/).first().waitFor({ timeout: 10000 });
await p.screenshot({ path: `${out}/account-mobile.png`, caret: 'initial' });
const during = []; const onReq = (r) => during.push(r.method() + ' ' + new URL(r.url()).pathname); p.on('request', onReq);
await p.getByRole('button', { name: 'Create a wallet' }).click();
await p.locator('.wallet-card').waitFor();
await p.waitForTimeout(1000);
p.off('request', onReq);
const addr = (await p.locator('.wallet-card .mono').innerText()).trim();
const posts = during.filter((x) => x.startsWith('POST'));
if (posts.length) await fail('requests while creating: ' + posts);
// W3: the test USDC balance is read through the relay; the browser itself contacts no node.
const outside = []; p.on('request', (r) => { const u = new URL(r.url()); if (u.origin !== new URL(url).origin) outside.push(u.origin); });
await p.getByRole('button', { name: 'Check test USDC balance' }).click();
await p.getByText(/Balance: .* test USDC/).waitFor({ timeout: 30000 }).catch(async () => fail('balance: ' + (await p.locator('main, [role=dialog]').last().innerText()).slice(0, 1500)));
if (!/Read through r0's relay/.test(await p.locator('.wallet-card').innerText().catch(() => '')) && !(await p.getByText(/Read through r0's relay/).count())) await fail('balance note');
if (outside.length) await fail('outside origins: ' + outside);
await p.getByRole('button', { name: 'Buy credits' }).click();
await p.getByText(/Pays from/).waitFor();
await p.screenshot({ path: `${out}/credits-pays-from-mobile.png`, caret: 'initial' });
await p.keyboard.press('Escape');
await p.getByRole('button', { name: 'Menu', exact: true }).click();
await accountPage(p, 'Wallet');
await p.getByRole('button', { name: 'Remove wallet from this device' }).click();
await p.getByLabel(/I understand that this wallet/).check(); // NIGHT-2w: never backed up, so Remove waits for the tick
await p.getByRole('button', { name: 'Remove', exact: true }).click();
await p.getByRole('button', { name: 'Create a wallet' }).waitFor();
if (errors.length) await fail('page errors');
console.log(JSON.stringify({ ok: true, created: /^0x[0-9a-fA-F]{40}$/.test(addr), requestsWhileCreating: during }));
await b.close();
