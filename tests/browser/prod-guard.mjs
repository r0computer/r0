// Production check of the prompt guard that sends no chat message: the warning must appear and nothing may be POSTed.
import { chromium } from './_browser.mjs';
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1280, height: 820 } });
const posts = []; p.on('request', (q) => { if (q.method() === 'POST' && true) posts.push(q.url()); });
await p.goto('https://app.r0.computer/');
await p.getByText('Skip intro').click(); await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('.badge').filter({ hasText: /Verified|Partly|Demo/ }).waitFor({ timeout: 60000 });
await p.waitForLoadState('networkidle'); await p.waitForTimeout(3000);
await p.locator('textarea').fill('test 4242 4242 4242 4242');
const n = posts.length; await p.keyboard.press('Enter');
await p.getByText('Check before sending').waitFor();
await p.waitForTimeout(800);
console.log(JSON.stringify({ panel: (await p.locator('.guard').innerText()).replace(/\n/g, ' | '), postsAfterEnter: posts.slice(n), userMessages: await p.locator('.msg.user').count() }));
await p.screenshot({ path: process.env.HOME + '/work/site/shots/app/v9-guard/27-guard-live-desktop.png' });
await b.close();
