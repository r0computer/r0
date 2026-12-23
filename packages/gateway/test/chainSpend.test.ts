// U-spendledger: the mainnet send path and the daily spend ledger, on a throwaway local anvil that claims chain id
// 8453 (no fork, no network access). Real Chain code, real signing; the "contract" is an address without code.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodeDeployData, parseAbi, type Hex, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { Chain } from '../src/chain.ts';
import { KeyLog } from '../src/keyLog.ts';
import { R0ReceiptAnchor_BYTECODE } from '../src/contractCode.ts';
import { entryLeaf, rootOf, bytesToHex } from '../../attest/src/tlog.ts';
import { SpendGuard } from '../src/spendGuard.ts';

const ANVIL = [path.join(os.homedir(), '.foundry/bin/anvil'), '/usr/local/bin/anvil'].find((p) => fs.existsSync(p));
const PK = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as Hex; // anvil's first test key
const ME = privateKeyToAccount(PK).address;
const REG = '0x00000000000000000000000000000000000c0de1' as Address;

describe.skipIf(!ANVIL)('mainnet sends and the spend ledger (U-spendledger)', () => {
  const port = 18450 + Math.floor(Math.random() * 90); // 18450..18539: below onchain.test's 18545 and testnetDeploy's 18600
  const rpc = `http://127.0.0.1:${port}`;
  let anvil: ChildProcess;
  const call = async (method: string, params: unknown[] = []) => (await (await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json() as any).result;
  beforeAll(async () => {
    anvil = spawn(ANVIL!, ['--host', '127.0.0.1', '--port', String(port), '--chain-id', '8453', '--base-fee', '1000000', '--silent'], { stdio: 'ignore' });
    for (let i = 0; i < 100; i++) { try { if (await call('eth_chainId')) return; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }
    anvil.kill(); throw new Error('anvil did not start');
  }, 30_000);
  afterAll(() => { anvil?.kill(); });

  const mk = (file: string) => new Chain({ network: 'base', chainId: 8453, rpc, registry: REG, anchor: REG, note: 'test' }, PK, { guard: new SpendGuard(file) });
  const rec = (c: Chain) => c.recordAttestation({ measurement: ('0x' + '01'.repeat(32)) as Hex, quoteHash: ('0x' + '02'.repeat(32)) as Hex, composeHash: ('0x' + '03'.repeat(32)) as Hex, mrtd: ('0x' + '04'.repeat(48)) as Hex, provider: 'p', model: 'm', verifiedAt: 1 });
  const nonce = async () => Number(BigInt(await call('eth_getTransactionCount', [ME, 'latest'])));
  const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-cs-')), 'spend.json');

  it('a mined send is recorded at its real cost and leaves no reservation', async () => {
    const f = tmp(), c = mk(f);
    const hash = await rec(c);
    const l = JSON.parse(fs.readFileSync(f, 'utf8'));
    expect(l.open).toEqual([]);
    expect(l.entries).toHaveLength(1);
    expect(l.entries[0].tx).toBe(hash);
    expect(BigInt(l.entries[0].wei)).toBeGreaterThan(0n);
  });

  it('the transaction is counted before it is broadcast (a crash after the broadcast cannot lose it)', async () => {
    const f = tmp(), c = mk(f), w = (c as any).wallet;
    const real = w.sendRawTransaction.bind(w);
    let seenAtBroadcast: any;
    w.sendRawTransaction = async (a: any) => { seenAtBroadcast = JSON.parse(fs.readFileSync(f, 'utf8')); await real(a); throw new Error('process died here'); };
    const before = await nonce();
    await expect(rec(c)).rejects.toThrow('process died here');
    await call('evm_mine');
    expect(await nonce()).toBe(before + 1);                       // it did reach the chain
    expect(seenAtBroadcast.open).toHaveLength(1);                 // and was already held in the ledger
    expect(new SpendGuard(f).spentToday()).toBe(BigInt(seenAtBroadcast.open[0].wei));
  });

  it('the check counts the 20% gas headroom that is actually sent', async () => {
    const f = tmp(), c = mk(f), w = (c as any).wallet;
    let limit = 0n, est = 0n;
    const real = w.prepareTransactionRequest.bind(w);
    w.prepareTransactionRequest = async (a: any) => { limit = BigInt(a.gas) * BigInt(a.maxFeePerGas); return real(a); };
    await rec(c);
    est = BigInt(JSON.parse(fs.readFileSync(f, 'utf8')).entries[0].wei);
    expect(limit).toBeGreaterThan(est);
    // A ledger whose remaining room covers only the old estimate (gas without headroom) now refuses.
    const g = new SpendGuard(tmp(), limit - 1n);
    const c2 = new Chain({ network: 'base', chainId: 8453, rpc, registry: REG, anchor: REG, note: 'test' }, PK, { guard: g });
    const before = await nonce();
    await expect(rec(c2)).rejects.toThrow('daily spend limit');
    expect(await nonce()).toBe(before);
  });

  for (const [name, content] of [['not JSON', '{"v":1,"entries":['], ['unknown shape', '{"v":2,"entries":[]}'], ['bad amount', '{"v":1,"entries":[{"day":"2026-12-22","tx":"0x1","wei":"-5"}]}']] as const) {
    it(`a ledger that is ${name} stops the send and is left as it was`, async () => {
      const f = tmp();
      fs.writeFileSync(f, content);
      const before = await nonce();
      await expect(rec(mk(f))).rejects.toThrow('daily spend limit');
      expect(await nonce()).toBe(before);
      expect(fs.readFileSync(f, 'utf8')).toBe(content);
    });
  }

  describe('a restart between broadcast and save does not block anchoring (U-anchorgap)', () => {
    let anchor: Address;
    beforeAll(async () => {
      const data = encodeDeployData({ abi: parseAbi(['constructor(address owner_, address anchorer_)']), bytecode: R0ReceiptAnchor_BYTECODE as Hex, args: [ME, ME] });
      const tx = await call('eth_sendTransaction', [{ from: ME, data }]);
      // anvil mines at once, but under a loaded full suite the receipt can still be null on the first read
      let rc: { contractAddress: Address } | null = null;
      for (let i = 0; i < 50 && !rc; i++) { rc = await call('eth_getTransactionReceipt', [tx]); if (!rc) await new Promise((ok) => setTimeout(ok, 100)); }
      anchor = rc!.contractAddress;
    });
    const mkA = () => new Chain({ network: 'base', chainId: 8453, rpc, registry: REG, anchor, note: 'test' }, PK, { guard: new SpendGuard(tmp()) });
    const dieAfterBroadcast = (c: Chain) => { const w = (c as any).wallet, real = w.sendRawTransaction.bind(w); w.sendRawTransaction = async (a: any) => { await real(a); throw new Error('process died here'); }; };

    it('a receipt batch knows its transaction before the broadcast, so the next round finds it onchain', async () => {
      const c = mkA(); dieAfterBroadcast(c); c.maxGasWei = 10n ** 12n;
      const root = ('0x' + '5a'.repeat(32)) as Hex;
      let sent: Hex | undefined;
      await expect(c.anchorRoot(root, 3, (h) => { sent = h; })).rejects.toThrow('process died here');
      await call('evm_mine');
      expect(sent).toMatch(/^0x[0-9a-f]{64}$/);
      expect(await mkA().anchoredTx(root, sent!)).toBe(sent);   // what receipts.ts asks before sending again
    });

    it('the key log sees its root is onchain already and does not send it again', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-kl-'));
      const kl = new KeyLog(path.join(dir, 'k.json'), { address: ME, sign: async () => '0x' });
      (kl as any).entries = [{ at: '2026-12-22T00:00:00Z', type: 'app', key: 'cc' }];
      const root = ('0x' + bytesToHex(rootOf((kl as any).entries.map(entryLeaf)))) as Hex;
      const c = mkA(); c.maxGasWei = 10n ** 12n; dieAfterBroadcast(c);
      await kl.anchor(c);                                         // broadcast went out, the save did not happen
      await call('evm_mine');
      expect(await c.isAnchored(root)).toBe(true);
      const before = await nonce();
      const c2 = mkA(); c2.maxGasWei = 10n ** 12n;
      await kl.anchor(c2);
      expect(await nonce()).toBe(before);
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'k.json'), 'utf8')).anchored).toEqual([`base:${root.slice(2)}`]);
    });
  });
});
