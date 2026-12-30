// Item 70: a reasoning model's reasoning is shown collapsed above the answer; an answer with reasoning only says so.
// usage: node tests/browser/reasoning.mjs <app url> <out dir>   (local demo stack: sends two messages)
import { showChecks } from './_look.mjs';
import { chromium } from './_browser.mjs';
const [url, out] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
const send = async (q) => {
  await p.locator('textarea').fill(q);
  await p.locator('.send').click();
  await p.locator('.msg.assistant .answer-row').last().waitFor({ timeout: 60000 });
  await p.locator('.send:not(.stop)').waitFor({ timeout: 90000 });
};
await send('Think first please #reasoning');
const d = p.locator('details.reasoning').last();
await d.waitFor({ timeout: 10000 });
const sum = await d.locator('summary').innerText();
if (!/^Reasoning \(\d+ words\)$/.test(sum)) fail('summary: ' + sum);
if (await d.evaluate((e) => e.open)) fail('reasoning should start collapsed');
await d.locator('summary').click();
const txt = await d.locator('.reasoning-text').innerText();
if (!txt.startsWith('The user asks a short question.')) fail('reasoning text: ' + txt);
if (await p.locator('.no-answer').count()) fail('no-answer note shown although there is an answer');
await p.screenshot({ path: `${out}/reasoning.png` });
// Item 76: the receipt covers the reasoning shown above the answer.
await showChecks(p); // APP-look: More > Show checks
await p.getByText(/and of the reasoning shown above/).first().waitFor({ timeout: 20000 }).catch(() => fail('receipt row does not mention reasoning'));
await p.getByText(/and of the reasoning shown above/).first().scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/reasoning-receipt.png` });
await p.keyboard.press('Escape');
// U-thinking: before the first word the chat says what is happening, and the reasoning can be read while it is written
await p.locator('textarea').fill('Think long #reasoning-long');
await p.locator('.send').click();
await p.getByText(/^(Checking the enclave|Waiting for the model)…$/).waitFor({ timeout: 10000 }).catch(() => fail('nothing shown before the first word'));
const th = p.locator('details.reasoning').last().locator('summary');
await p.waitForFunction(() => /^Thinking… \(\d+ words?\)$/.test([...document.querySelectorAll('details.reasoning summary')].at(-1)?.textContent ?? ''), null, { timeout: 20000 }).catch(() => fail('no live reasoning'));
const w1 = Number((await th.innerText()).match(/\d+/)[0]);
await th.click();
await p.waitForTimeout(700);
const w2 = Number((await th.innerText()).match(/\d+/)[0]);
if (!(w2 > w1)) fail(`reasoning does not grow (${w1}, ${w2})`);
if (!(await p.locator('details.reasoning').last().evaluate((e) => e.open))) fail('reasoning closed itself while it was written');
await p.screenshot({ path: `${out}/thinking.png`, caret: 'initial' });
await p.locator('.send:not(.stop)').waitFor({ timeout: 90000 });
if (!/^Reasoning \(/.test(await th.innerText())) fail('still thinking after the answer');
if (await p.locator('.waiting').count()) fail('waiting line stays');
await send('Only think #reasoning-only');
const note = p.locator('.no-answer').last();
await note.waitFor({ timeout: 10000 });
if ((await note.innerText()) !== 'The model used its output on reasoning and gave no answer. Try again, or ask for a shorter answer.') fail('note text');
await note.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/reasoning-only.png` });
// kept after reload (stored with the answer in the encrypted vault)
await p.reload();
await p.locator('.history .hist').first().click();
await p.locator('details.reasoning').first().waitFor({ timeout: 30000 });
if ((await p.locator('details.reasoning').count()) !== 3) fail('reasoning not kept after reload');
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, summary: sum }));
await b.close();
