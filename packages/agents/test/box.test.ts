// BOX-page: the device check, the page's words and the moments.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { leafOf } from '../../attest/src/receipt.ts';
import { makeBoxReceipt, r0 } from './boxFixture.ts';
import { buildTree, ANCHOR_CHAINS, ANCHORED_AT, BASE_MAINNET } from '../../attest/src/anchorCheck.ts';
import { checkRecord, onBase, signerOf } from '../src/boxCheck.ts';
import { changedAnswer, fallbackWords, quotaWords, toldText, type BoxRecord, type BoxState } from '../src/box.ts';
import { BOX_MOMENTS, BOX_SYSTEM, boxQuestion, decisionOf } from '../../cli/src/boxMoments.ts';

const html = fs.readFileSync(new URL('../blackbox/index.html', import.meta.url), 'utf8');

describe('black box device check (BOX-page)', () => {
  it('passes the record as made, fails a changed decision in plain words, passes again when put back', async () => {
    const r = await makeBoxReceipt();
    expect(signerOf(r.receiptHash, r.r0.signature)).toBe(r0.address.toLowerCase());
    const ok = checkRecord(r, r0.address);
    expect(ok.map((l) => l.ok)).toEqual([true, true, true]);
    const changed = { ...r, content: { ...r.content!, answer: changedAnswer(r.content!.answer) } };
    expect(changed.content.answer).toMatch(/^DECISION: DO NOTHING\nWHY:/);
    const bad = checkRecord(changed, r0.address);
    expect(bad[0]).toMatchObject({ id: 'text', ok: false });
    expect(bad[0].text).toMatch(/^This record was changed\. .* fingerprint r0 signed at 2026-12-27 22:00 UTC/);
    expect(bad[1].ok && bad[2].ok).toBe(true); // only the text is wrong: the receipt itself is untouched
    expect(checkRecord({ ...changed, content: r.content }, r0.address).every((l) => l.ok)).toBe(true);
    // a changed rule (what the agent was told) fails the same way
    const told = { ...r, content: { ...r.content!, messages: [r.content!.messages[0], { role: 'user', content: r.content!.messages[1].content.replace('3,200', '3,100') }] } };
    expect(checkRecord(told, r0.address)[0].ok).toBe(false);
  });

  it("fails a receipt signed by another key, or with changed fields, or a bad enclave signature", async () => {
    const r = await makeBoxReceipt();
    expect(checkRecord(r, privateKeyToAccount(generatePrivateKey()).address)[1]).toMatchObject({ ok: false, text: "The receipt is not signed by r0's current receipt key." });
    expect(checkRecord({ ...r, core: { ...r.core, model: 'other/model' } }, r0.address)[1]).toMatchObject({ ok: false, text: 'The receipt itself was changed after r0 signed it.' });
    expect(checkRecord({ ...r, core: { ...r.core, enclaveSig: { ...r.core.enclaveSig!, signature: '00'.repeat(64) } } }, r0.address)[2].ok).toBe(false);
    expect(signerOf(r.receiptHash, '0x1234')).toBeUndefined();
  });

  it('says not yet without a batch path, yes when the contract holds the root, no for a changed record', async () => {
    const r = await makeBoxReceipt();
    expect((await onBase(r, Date.parse('2026-12-27T23:00:00Z'), fetch, Date.parse('2026-12-27T22:41:30Z'))).text).toBe('Not yet. r0 usually writes receipts to Base within a minute; the next batch is due in about 19 min.');
    const leaf = leafOf(r.receiptHash), other = '0x' + '11'.repeat(32);
    const { root, proofs } = buildTree([leaf, other]);
    const anchored = { ...r, anchor: { v: 1 as const, chainId: BASE_MAINNET, contract: ANCHOR_CHAINS[BASE_MAINNET].contract, root, proof: proofs.get(leaf)! } };
    const calls: any[] = [];
    const node = (async (url: string, init: any) => { const b = JSON.parse(init.body); calls.push([url, b]); return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: b.params[0].data === ANCHORED_AT + root.slice(2) ? '0x' + (1798416000).toString(16).padStart(64, '0') : '0x' + '0'.repeat(64) })); }) as unknown as typeof fetch;
    const yes = await onBase(anchored, undefined, node);
    expect(yes.state).toBe('yes');
    expect(yes.text).toMatch(/^Yes, since 2026-12-28 \d\d:\d\d UTC\. Read from r0's contract on Base just now, on this device\.$/);
    expect(calls[0][0]).toBe('https://mainnet.base.org');
    const no = await onBase({ ...anchored, content: { ...r.content!, answer: 'DECISION: DO NOTHING' } }, undefined, node);
    expect(no).toMatchObject({ state: 'no', text: 'No: the changed record is not the one r0 wrote to Base.' });
    const wrongRoot = await onBase({ ...anchored, anchor: { ...anchored.anchor, root: other, proof: [] } }, undefined, node);
    expect(wrongRoot.state).toBe('no'); // the path does not lead from this receipt to that root
  });
});

describe('black box page words (BOX-page)', () => {
  const rec = { id: 1, moment: 0, at: '2026-12-27T21:10:00.000Z', model: 'm', ms: 2100 } as unknown as BoxRecord;
  it('says why there is no live run and what is shown instead', () => {
    expect(fallbackWords('daily_limit', undefined, rec, 40)).toBe("Today's 40 live runs are used up, so this is a real earlier run from 2026-12-27 21:10 UTC.");
    expect(fallbackWords('running', undefined, rec, 40)).toBe("Another visitor's run is going on right now, so this is a real earlier run from 2026-12-27 21:10 UTC.");
    expect(fallbackWords('failed', 'No answer: timeout.', rec, 40)).toBe('The live run did not go through (No answer: timeout), so this is a real earlier run from 2026-12-27 21:10 UTC.');
    expect(fallbackWords('daily_limit', undefined, null, 40)).toMatch(/no earlier run to show yet\. Try another moment\.$/);
    const s: BoxState = { limit: 40, used: 3, left: 37, perVisitor: 3, canRun: true, signer: '0x', records: [] };
    expect(quotaWords(s)).toBe('37 of 40 live runs left today, at most 3 for you. After that, each moment shows a real earlier run.');
    expect(quotaWords({ ...s, left: 0, canRun: false, why: 'daily_limit' })).toMatch(/^Today's 40 live runs are used up/);
  });
  it('changes a decision to its opposite and reads the decision line', () => {
    expect(changedAnswer('DECISION: DO NOTHING\nWHY: still above 2,900.')).toBe('DECISION: SELL ALL OF IT NOW\nWHY: still above 2,900.');
    expect(changedAnswer('Sell 10%')).toBe('DECISION: DO NOTHING');
    expect(decisionOf('**DECISION:** Sell 10% of the ETH\nWHY: x')).toBe('Sell 10% of the ETH');
  });
  it('shows what the agent was told', async () => {
    expect(toldText(await makeBoxReceipt())).toBe('Rule: Sell 10% of the ETH if the price falls below 3,200 while trading volume rises.\nMarket now: ETH is at 3,184. Volume is up 38% in the last hour.\nWhat do you do?');
  });
  it('has four moments, one where the rule says do nothing, and says prices are made up', () => {
    expect(BOX_MOMENTS).toHaveLength(4);
    expect(BOX_MOMENTS.filter((m) => m.expect === 'nothing')).toHaveLength(1);
    expect(BOX_SYSTEM).toMatch(/prices are made up and nothing is traded/);
    expect(html).toMatch(/Prices here are made up\. Nothing is traded\. This is not advice\./);
  });
  it('stays out of search engines and names no partner, no token', () => {
    expect(html).toContain('<meta name="robots" content="noindex, nofollow" />');
    expect(html).toMatch(/connect-src https:\/\/api\.r0\.computer https:\/\/mainnet\.base\.org https:\/\/sepolia\.base\.org;/);
    const all = [html, ...['box.ts', 'boxCheck.ts', 'box.css'].map((f) => fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8')), fs.readFileSync(new URL('../../cli/src/boxMoments.ts', import.meta.url), 'utf8')].join('\n');
    expect(all).not.toMatch(/\$R0|token launch|sealed/i);
    expect(html).toContain('node blackbox.mjs start');
    expect(html).toContain('node blackbox.mjs check');
  });
  it('is not linked from the agents page', () => {
    const main = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8') + fs.readFileSync(new URL('../public/agent.md', import.meta.url), 'utf8');
    expect(main).not.toMatch(/blackbox\//);
  });
});
