// E2E (demo stack), U-speed2: the device keeps the key log entries of the last log that checked out and downloads only
// new ones; a damaged copy is never trusted (the full log is downloaded and checked again, and the check passes).
// Usage: node tests/browser/keylogcache.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.addInitScript(() => { globalThis.__r0trace = []; });
const open = async () => {
  await p.goto('about:blank'); // a new page each time (the same URL again would only change the hash)
  await p.goto(url + '#/integrity');
  await p.getByText("Keys r0 gave this device are in r0's public key log").waitFor({ timeout: 30000 });
  return p.evaluate(() => globalThis.__r0trace.map((t) => t.label).filter((l) => /^keylog (fetch|check)/.test(l)));
};
const first = await open();
const size = await p.evaluate(() => JSON.parse(localStorage.getItem('r0-keylog-head')).size);
assert.ok(size >= 5, 'a log');
assert.ok(first.includes(`keylog fetch ${size} of ${size}`), 'first check downloads the whole log: ' + first);
assert.equal(await p.evaluate(() => JSON.parse(localStorage.getItem('r0-keylog-entries')).entries.length), size, 'entries kept');
// a new page (new in-memory state): nothing new to download, the whole log still checked
const second = await open();
assert.ok(second.includes(`keylog fetch 0 of ${size}`), 'second check downloads nothing: ' + second);
assert.ok(second.includes(`keylog check ${size} entries`), 'all entries still checked');
// the kept copy is damaged: the check downloads in full, passes, and the copy is replaced
await p.evaluate(() => { const v = JSON.parse(localStorage.getItem('r0-keylog-entries')); v.entries[1] = { ...v.entries[1], value: 'f'.repeat(64) }; localStorage.setItem('r0-keylog-entries', JSON.stringify(v)); });
const third = await open();
assert.ok(third.includes(`keylog fetch 0 of ${size}`) && third.includes(`keylog fetch ${size} of ${size}`), 'damaged copy: full download after the failed check: ' + third);
assert.doesNotMatch(await p.locator('.page').innerText(), /key log.{0,40}(failed|does not match)/i);
// every check that started on the damaged copy ended with a full download (none reported the copy's failure)
assert.equal(third.filter((l) => l === `keylog fetch 0 of ${size}`).length, third.filter((l) => l === `keylog fetch ${size} of ${size}`).length, 'each run on the damaged copy rechecked in full: ' + third);
assert.notEqual(await p.evaluate(() => JSON.parse(localStorage.getItem('r0-keylog-entries')).entries[1].value), 'f'.repeat(64), 'copy replaced');
// a kept copy longer than the log (another log) is not used
await p.evaluate(() => { const v = JSON.parse(localStorage.getItem('r0-keylog-entries')); v.entries.push(v.entries[0]); localStorage.setItem('r0-keylog-entries', JSON.stringify(v)); });
const fourth = await open();
assert.ok(fourth.includes(`keylog fetch ${size} of ${size}`), 'longer copy ignored: ' + fourth);
assert.deepEqual(errors, []);
console.log(JSON.stringify({ ok: true, size, first, second, third }));
await b.close();
