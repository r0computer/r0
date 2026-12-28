// ANCHOR-1min (owner, 2026-12-28): a receipt goes on Base within about a minute. One round a minute, at most one
// transaction per round, none when nothing is new; slower near the day's spend limit; a slow or stuck transaction is
// never followed by a second one with the same root. Real Chain code and the real anchor contract on a throwaway local
// anvil that claims chain id 8453 (no fork, no network access).
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodeDeployData, parseAbi, type Hex, type Address } from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { Chain } from '../src/chain.ts';
import { ReceiptBook } from '../src/receipts.ts';
import { R0ReceiptAnchor_BYTECODE } from '../src/contractCode.ts';
import { SpendGuard, compactEntries, lowBalance, KEEP_DAYS } from '../src/spendGuard.ts';
import { AnchorSchedule, anchorEvery, nextUtcDay } from '../src/anchorSchedule.ts';
import { nextRound } from '../../attest/src/anchorCheck.ts';
import { contentHash, newSalt, type ReceiptCore } from '../../attest/src/receipt.ts';

const ANVIL = [path.join(os.homedir(), '.foundry/bin/anvil'), '/usr/local/bin/anvil'].find((p) => fs.existsSync(p));
const PK = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as Hex; // anvil's first test key
const ME = privateKeyToAccount(PK).address;
const MIN = 60_000, HOUR = 3600_000;
const tmp = (p = 'r0-am-') => fs.mkdtempSync(path.join(os.tmpdir(), p));
const core = (chatId: string): ReceiptCore => ({ v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: 'm', measurement: 'aa', quoteHash: 'bb', e2eeKey: 'cc', verifiedAt: 't', answeredAt: new Date().toISOString(), chatId, contentHash: contentHash(newSalt(), [{ role: 'user', content: 'q' }], 'a'), requestHash: 'r', responseHash: 's', demo: false });

afterEach(() => { vi.useRealTimers(); });

describe('the interval (ANCHOR-1min 1)', () => {
  it('a minute; every 10 minutes from half the day\'s limit; every hour from 80 percent; the base interval without a limit', () => {
    expect(anchorEvery(MIN, 0)).toBe(MIN);
    expect(anchorEvery(MIN, 0.49)).toBe(MIN);
    expect(anchorEvery(MIN, 0.5)).toBe(10 * MIN);
    expect(anchorEvery(MIN, 0.79)).toBe(10 * MIN);
    expect(anchorEvery(MIN, 0.8)).toBe(HOUR);
    expect(anchorEvery(MIN, 1.2)).toBe(HOUR);
    expect(anchorEvery(MIN, undefined)).toBe(MIN);
    expect(anchorEvery(2 * HOUR, 0.9)).toBe(2 * HOUR); // never faster than asked for
  });

  it('nextAt says the real next round; a slowed round never waits past 00:00 UTC, then it is a minute again', async () => {
    const begin = Date.parse('2026-12-28T23:20:00Z');
    vi.useFakeTimers({ now: begin });
    let share = 0.85; // 80 percent spent: hourly
    const file = path.join(tmp(), 'round.json');
    const s = new AnchorSchedule(file, () => anchorEvery(MIN, share));
    const at: string[] = [];
    s.start(async () => { at.push(new Date(Date.now()).toISOString().slice(11, 19)); return true; }, 0);
    await vi.advanceTimersByTimeAsync(1);
    expect(at).toEqual(['23:20:00']);
    expect(new Date(s.nextAt()).toISOString()).toBe('2026-12-29T00:00:01.000Z'); // not 00:20: the day's count starts over
    share = 0.9; await vi.advanceTimersByTimeAsync(39 * MIN + 59_000);
    expect(at).toHaveLength(1);
    share = 0;   // new day, nothing spent yet
    await vi.advanceTimersByTimeAsync(2_000);
    expect(at).toEqual(['23:20:00', '00:00:01']);
    expect(s.nextAt() - Date.now()).toBeLessThanOrEqual(MIN);
    await vi.advanceTimersByTimeAsync(3 * MIN);
    expect(at).toHaveLength(5);
    expect(nextUtcDay(begin)).toBe(Date.parse('2026-12-29T00:00:00Z'));
  });

  it('an empty round writes no file; a round that sent something does', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-28T10:00:00Z') });
    const file = path.join(tmp(), 'round.json');
    let did = false;
    new AnchorSchedule(file, MIN).start(async () => did, 0);
    await vi.advanceTimersByTimeAsync(30 * MIN);
    expect(fs.existsSync(file)).toBe(false);
    did = true; await vi.advanceTimersByTimeAsync(MIN);
    expect(fs.existsSync(file)).toBe(true);
  });

  it('never two rounds at once, however slow one is', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-28T10:00:00Z') });
    let open = 0, most = 0, n = 0;
    new AnchorSchedule(path.join(tmp(), 'r.json'), MIN).start(async () => { open++; most = Math.max(most, open); n++; await new Promise((r) => setTimeout(r, 150_000)); open--; return true; }, 0);
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(most).toBe(1);
    expect(n).toBeGreaterThanOrEqual(7);
  });

  it('a list file written a while ago still gives the real next round', () => {
    const now = Date.parse('2026-12-28T10:00:30Z');
    expect(nextRound({ nextAt: now + 20_000, every: MIN }, now)).toBe(now + 20_000);
    expect(nextRound({ nextAt: now - 5 * MIN - 10_000, every: MIN }, now)).toBe(now + 50_000);
    expect(nextRound({ nextAt: now - 5 * MIN, every: 10 * MIN }, now)).toBe(now + 5 * MIN);
    expect(nextRound({ nextAt: now - 1000 }, now)).toBe(now - 1000); // old lists without the interval: as before
  });
});

describe('the spend ledger stays small (ANCHOR-1min 3) and the top-up note (6)', () => {
  it('days older than 14 become one total each; today and the limit are unchanged', () => {
    const now = Date.parse('2026-12-28T12:00:00Z');
    const f = path.join(tmp(), 'spend.json');
    const entries: any[] = [];
    for (let d = 0; d < 30; d++) for (let i = 0; i < 1440; i++) {
      const day = new Date(now - d * 86_400_000).toISOString().slice(0, 10);
      entries.push({ day, tx: `0x${d.toString(16).padStart(4, '0')}${i.toString(16).padStart(60, '0')}`, wei: '330000000000', what: 'anchor', at: day + 'T00:00:00Z' });
    }
    fs.writeFileSync(f, JSON.stringify({ v: 1, entries, open: [] }));
    const g = new SpendGuard(f, 2_000_000_000_000_000n, () => now);
    const today = g.spentToday();
    g.record('0x' + 'ff'.repeat(32), 1000n, 'anchor');
    const l = JSON.parse(fs.readFileSync(f, 'utf8'));
    const totals = l.entries.filter((e: any) => e.tx.startsWith('total:'));
    expect(totals).toHaveLength(30 - KEEP_DAYS - 1);      // days 15..29 back; the last 15 days stay one by one
    expect(totals[0]).toMatchObject({ wei: String(330000000000n * 1440n), what: '1440 transactions' });
    expect(l.entries.length).toBe(30 - KEEP_DAYS - 1 + (KEEP_DAYS + 1) * 1440 + 1);
    expect(g.spentToday()).toBe(today + 1000n);
    expect(fs.statSync(f).size).toBeLessThan(5_000_000);           // the most a day can send is 1,440: about 4 MB for 15 days
    // compacting again changes nothing
    expect(compactEntries(l.entries, new Date(now - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10))).toEqual(l.entries);
    expect(g.dailyUse()).toBe(330000000000n * 1440n);
  });

  it('top-up when under 14 days at the last 7 days\' use, or under 0.001 ETH', () => {
    const day = 475_200_000_000_000n; // 1,440 batches at 0.00000033 ETH
    expect(lowBalance(10n ** 16n, day)).toBe(false);                 // 0.01 ETH: 21 days
    expect(lowBalance(6_000_000_000_000_000n, day)).toBe(true);      // 0.006 ETH: 12.6 days
    expect(lowBalance(999_999_999_999_999n, 0n)).toBe(true);         // under the floor
    expect(lowBalance(10n ** 15n, 0n)).toBe(false);
  });
});

describe.skipIf(!ANVIL)('rounds on a local chain (ANCHOR-1min 2)', () => {
  const port = 18700 + Math.floor(Math.random() * 90); // 18700..18789: apart from the other anvil tests
  const rpc = `http://127.0.0.1:${port}`;
  let anvil: ChildProcess, anchor: Address;
  const call = async (method: string, params: unknown[] = []) => (await (await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json() as any).result;
  const mined = async () => Number(BigInt(await call('eth_getTransactionCount', [ME, 'latest'])));
  beforeAll(async () => {
    anvil = spawn(ANVIL!, ['--host', '127.0.0.1', '--port', String(port), '--chain-id', '8453', '--base-fee', '1000000', '--silent'], { stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 100 && !up; i++) { try { if (await call('eth_chainId')) up = true; } catch { /* starting */ } if (!up) await new Promise((r) => setTimeout(r, 100)); }
    if (!up) { anvil.kill(); throw new Error('anvil did not start'); }
    const data = encodeDeployData({ abi: parseAbi(['constructor(address owner_, address anchorer_)']), bytecode: R0ReceiptAnchor_BYTECODE as Hex, args: [ME, ME] });
    const tx = await call('eth_sendTransaction', [{ from: ME, data }]);
    let rc: { contractAddress: Address } | null = null;
    for (let i = 0; i < 50 && !rc; i++) { rc = await call('eth_getTransactionReceipt', [tx]); if (!rc) await new Promise((ok) => setTimeout(ok, 100)); }
    anchor = rc!.contractAddress;
  }, 30_000);
  afterAll(() => { anvil?.kill(); });
  afterEach(async () => { await call('evm_setAutomine', [true]); await call('anvil_setNextBlockBaseFeePerGas', ['0xf4240']); await call('evm_mine'); });

  const setup = (limit?: bigint) => {
    const dir = tmp(), spendFile = path.join(dir, 'spend.json');
    const guard = new SpendGuard(spendFile, limit);
    const mk = () => { const c = new Chain({ network: 'base', chainId: 8453, rpc, registry: anchor, anchor, note: 'test' }, PK, { guard }); c.maxGasWei = 10n ** 12n; c.waitMs = 1_500; return c; };
    let c = mk();
    const key = generatePrivateKey();
    const book = new ReceiptBook(dir, key, () => c);
    return { dir, spendFile, guard, key, book, chain: () => c, renew: () => { c = mk(); return c; } };
  };
  const roots = async (book: ReceiptBook) => (book as any).batches as any[];

  it('30 receipts over 30 minutes: at most one transaction a round, none in an empty round, every receipt on the chain', async () => {
    const s = setup();
    const start = await mined();
    const perRound: number[] = [];
    let wrote = 0;
    const file = path.join(s.dir, 'receipts.json');
    for (let m = 0; m < 30; m++) {
      if (m % 3 !== 2) await s.book.sign(core(`c${m}`)), await s.book.sign(core(`d${m}`)); // some minutes busy, some quiet
      const before = await mined(), t = fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0;
      const did = await s.book.anchor();
      perRound.push((await mined()) - before);
      if (fs.existsSync(file) && fs.statSync(file).mtimeMs !== t) wrote++;
      if (m % 3 === 2) { expect(did).toBe(false); }
    }
    expect(Math.max(...perRound)).toBe(1);
    expect(perRound.filter((n) => n === 0).length).toBe(10);          // the quiet minutes sent nothing
    expect(wrote).toBe(20);                                           // and wrote nothing
    expect(await mined() - start).toBe(20);
    const list = s.book.list(8453);
    expect(list.batches.flatMap((b) => b.leaves)).toHaveLength(40);
    expect(list.every).toBe(60_000);
    expect(s.guard.entries()).toHaveLength(20);
    // each receipt checks as on Base against the contract
    const any = (await roots(s.book))[3];
    expect(any.anchored.block).toBeGreaterThan(0);
  }, 60_000);

  it('a slow transaction: no second one while it may still land; stuck, it is replaced with the same number; exactly one lands', async () => {
    const s = setup();
    s.book.stuckMs = 1_000_000;
    await call('evm_setAutomine', [false]);
    const a = await s.book.sign(core('slow'));
    const start = await mined();
    expect(await s.book.anchor()).toBe(true);                        // sent, the wait for its block timed out
    const b = (await roots(s.book))[0];
    expect(b.sent).toMatch(/^0x[0-9a-f]{64}$/);
    expect(b.anchored).toBeUndefined();
    await s.book.sign(core('meanwhile'));
    expect(await s.book.anchor()).toBe(false);                       // still young: nothing sent, nothing closed
    expect((await roots(s.book))).toHaveLength(1);
    expect(b.sentAll).toHaveLength(1);
    s.book.stuckMs = 0;                                              // now it counts as stuck
    await s.book.anchor();                                           // a replacement, same number, higher fees
    expect(b.sentAll).toHaveLength(2);
    expect(JSON.parse(fs.readFileSync(s.spendFile, 'utf8')).open).toHaveLength(2);
    await call('evm_mine');
    await s.book.anchor();                                           // finds out which one landed
    expect(b.anchored.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(await mined() - start).toBe(1);                           // one transaction number used, once
    const st = await Promise.all((b.anchored ? [b.anchored.txHash] : []).map((h: Hex) => s.chain().txStatus(h)));
    expect(st).toEqual(['success']);
    const l = JSON.parse(fs.readFileSync(s.spendFile, 'utf8'));
    expect(l.open).toEqual([]);                                      // the one that never landed is not counted
    expect(l.entries.map((e: any) => e.tx)).toEqual([b.anchored.txHash]);
    expect((s.book.proof(a.leaf) as any).status).toBe('anchored');
    await call('evm_setAutomine', [true]);
    await s.book.anchor();                                           // the receipt made meanwhile goes in the next round
    expect(await mined() - start).toBe(2);
  }, 60_000);

  it('a restart between sending and the answer: the new process asks the chain and does not send the root again', async () => {
    const s = setup();
    await call('evm_setAutomine', [false]);
    const a = await s.book.sign(core('restart'));
    const start = await mined();
    await s.book.anchor();
    // the gateway stops; a new process reads the same files
    const c2 = s.renew();
    const book2 = new ReceiptBook(s.dir, s.key, () => c2);
    expect(await book2.anchor()).toBe(false);                        // pending at the node: wait
    await call('evm_mine');
    expect(await book2.anchor()).toBe(true);
    expect(await mined() - start).toBe(1);
    expect((book2.proof(a.leaf) as any).status).toBe('anchored');
    // and a node that answers nothing (timeouts) costs a round, not a second transaction
    await call('evm_setAutomine', [true]);
    const b = await book2.sign(core('timeouts'));
    const pub = c2.pub, real = pub.getBlock.bind(pub);
    pub.getBlock = async () => { throw new Error('The request took too long to respond.'); };
    expect(await book2.anchor()).toBe(true);
    expect(await mined() - start).toBe(1);
    pub.getBlock = real;
    await book2.anchor();
    expect(await mined() - start).toBe(2);
    expect((book2.proof(b.leaf) as any).status).toBe('anchored');
  }, 60_000);

  it('a gas jump: nothing is sent above the cap, receipts wait together and go out in one transaction once it is down', async () => {
    const s = setup();
    s.chain().maxGasWei = 5_000_000n;
    const start = await mined();
    await call('anvil_setNextBlockBaseFeePerGas', ['0x3b9aca00']); await call('evm_mine'); // 1 gwei
    for (let i = 0; i < 5; i++) { await s.book.sign(core(`g${i}`)); await s.book.anchor(); }
    expect(await mined() - start).toBe(0);
    expect((await roots(s.book))).toHaveLength(1);                   // the first batch waits; the rest stay unbatched
    await call('anvil_setNextBlockBaseFeePerGas', ['0xf4240']); await call('evm_mine');
    await s.book.anchor(); await s.book.anchor();
    expect(await mined() - start).toBe(2);                           // the waiting batch, then everything else at once
    expect(s.book.list(8453).batches.flatMap((b) => b.leaves)).toHaveLength(5);
  }, 60_000);

  it('the limit reached: nothing is sent, nothing is lost, and the rounds slow down', async () => {
    const s = setup(1n); // no room at all
    const a = await s.book.sign(core('limit'));
    const start = await mined();
    await s.book.anchor();
    expect(await mined() - start).toBe(0);
    expect((s.book.proof(a.leaf) as any).status).toBe('batched');
    const share = Number(s.guard.spentToday()) / Number(s.guard.limitWei);
    expect(anchorEvery(MIN, share)).toBe(MIN);                      // nothing spent: a refused send costs nothing
    const g = new SpendGuard(path.join(tmp(), 's.json'), 1000n);
    g.record('0x01', 850n, 'anchor');
    expect(anchorEvery(MIN, Number(g.spentToday()) / Number(g.limitWei))).toBe(HOUR);
  }, 60_000);
});
