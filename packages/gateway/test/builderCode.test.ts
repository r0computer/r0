// B-code: the Base Builder Code suffix (ERC-8021 Schema 0) on r0's own anchor and registry transactions.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodeDeployData, encodeFunctionData, decodeFunctionData, parseAbi, type Hex, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { Attribution } from 'ox/erc8021';
import { dataSuffix, readSuffix, operatorSuffix, main2Suffix, withSuffix, R0_BUILDER_CODE } from '../src/builderCode.ts';
import { Chain, ANCHOR_ABI, REGISTRY_ABI } from '../src/chain.ts';
import { R0ReceiptAnchor_BYTECODE } from '../src/contractCode.ts';
import { SpendGuard } from '../src/spendGuard.ts';

describe('builder code suffix (B-code)', () => {
  it('matches the worked example in the Base docs and the ox encoder', () => {
    expect(dataSuffix(['bc_b7k3p9da'])).toBe('0x62635f62376b33703964610b0080218021802180218021802180218021');
    expect(dataSuffix(['baseapp'])).toBe('0x62617365617070070080218021802180218021802180218021');
    for (const codes of [[R0_BUILDER_CODE], ['a', 'bc_92a85pxr']]) expect(dataSuffix(codes)).toBe(Attribution.toDataSuffix({ codes }));
  });
  it('reads back, is on by default with r0 code, and can be turned off or replaced', () => {
    expect(readSuffix(('0xabcdef' + dataSuffix(['x', 'bc_92a85pxr']).slice(2)) as Hex)).toEqual(['x', 'bc_92a85pxr']);
    expect(readSuffix('0xabcdef')).toBeUndefined();
    expect(operatorSuffix({})).toBe(dataSuffix(['bc_92a85pxr']));
    expect(operatorSuffix({ R0_BUILDER_CODE: 'off' })).toBe('');
    expect(operatorSuffix({ R0_BUILDER_CODE: 'bc_other' })).toBe(dataSuffix(['bc_other']));
    expect(() => dataSuffix(['a,b'])).toThrow();
    expect(() => dataSuffix(['caf\u00e9'])).toThrow();
    expect(withSuffix('0x12', '')).toBe('0x12');
    // MAIN2: off unless the owner decides and it is switched on by name
    expect(main2Suffix({})).toBe(''); expect(main2Suffix({ R0_MAIN2_BUILDER_CODE: '1' })).toBe('');
    expect(main2Suffix({ R0_MAIN2_BUILDER_CODE: 'on' })).toBe(dataSuffix([R0_BUILDER_CODE]));
  });
  it('the anchor and registry calls decode to the same arguments with the suffix', () => {
    const root = ('0x' + '7e'.repeat(32)) as Hex, s = operatorSuffix({});
    const a = decodeFunctionData({ abi: ANCHOR_ABI, data: withSuffix(encodeAnchor(root, 9), s) });
    expect(a.functionName).toBe('anchor'); expect(a.args).toEqual([root, 9]);
    const r = { measurement: ('0x' + '01'.repeat(32)) as Hex, quoteHash: ('0x' + '02'.repeat(32)) as Hex, composeHash: ('0x' + '03'.repeat(32)) as Hex, mrtd: ('0x' + '04'.repeat(48)) as Hex };
    const args = [r.measurement, r.quoteHash, r.composeHash, r.mrtd, 'p', 'm', 1n] as const;
    const d = decodeFunctionData({ abi: REGISTRY_ABI, data: withSuffix(encodeRecord(args), s) });
    expect(d.args).toEqual(args);
  });
});

const encodeAnchor = (root: Hex, n: number) => encodeFunctionData({ abi: ANCHOR_ABI, functionName: 'anchor', args: [root, n] });
const encodeRecord = (args: readonly unknown[]) => encodeFunctionData({ abi: REGISTRY_ABI, functionName: 'recordOffchain', args: args as any });

const ANVIL = [path.join(os.homedir(), '.foundry/bin/anvil'), '/usr/local/bin/anvil'].find((p) => fs.existsSync(p));
const PK = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as Hex; // anvil's first test key
const ME = privateKeyToAccount(PK).address;

for (const net of [{ network: 'base', chainId: 8453 }, { network: 'anvil', chainId: 84532 }] as const) {
  describe.skipIf(!ANVIL)(`the real anchor contract accepts a suffixed anchor(bytes32,uint32) (${net.network} send path)`, () => {
    const port = 18200 + Math.floor(Math.random() * 100) + (net.chainId === 8453 ? 0 : 100); // 18200..18399, below chainSpend 18450
    const rpc = `http://127.0.0.1:${port}`;
    let anvil: ChildProcess, anchor: Address;
    const call = async (method: string, params: unknown[] = []) => (await (await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json() as any).result;
    beforeAll(async () => {
      anvil = spawn(ANVIL!, ['--host', '127.0.0.1', '--port', String(port), '--chain-id', String(net.chainId), '--base-fee', '1000000', '--silent'], { stdio: 'ignore' });
      let up = false;
      for (let i = 0; i < 100 && !up; i++) { try { up = !!(await call('eth_chainId')); } catch { /* starting */ } if (!up) await new Promise((r) => setTimeout(r, 100)); }
      if (!up) { anvil.kill(); throw new Error('anvil did not start'); }
      const data = encodeDeployData({ abi: parseAbi(['constructor(address owner_, address anchorer_)']), bytecode: R0ReceiptAnchor_BYTECODE as Hex, args: [ME, ME] });
      const tx = await call('eth_sendTransaction', [{ from: ME, data }]);
      for (let i = 0; i < 100 && !anchor; i++) { anchor = (await call('eth_getTransactionReceipt', [tx]))?.contractAddress; if (!anchor) await new Promise((r) => setTimeout(r, 100)); }
      if (!anchor) throw new Error(`no deploy receipt (tx ${tx})`);
    }, 30_000);
    afterAll(() => { anvil?.kill(); });

    it('sends with the code, the root is anchored with its event, and the input ends with the suffix', async () => {
      const info = { network: net.network, chainId: net.chainId, rpc, registry: anchor, anchor, note: 'test' } as any;
      const c = net.network === 'base' ? new Chain(info, PK, { guard: new SpendGuard(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-bc-')), 's.json')) }) : new Chain(info, PK);
      c.maxGasWei = 10n ** 12n;
      expect(c.suffix).toBe(dataSuffix([R0_BUILDER_CODE]));
      const root = ('0x' + (net.chainId === 8453 ? '6b' : '6c').repeat(32)) as Hex;
      const hash = await c.anchorRoot(root, 4);
      if (net.network !== 'base') await c.pub.waitForTransactionReceipt({ hash });
      expect(await c.isAnchored(root)).toBe(true);
      expect(await c.anchoredWhere(hash, root)).toMatchObject({ batch: expect.any(Number) });
      const tx = await call('eth_getTransactionByHash', [hash]);
      expect(readSuffix(tx.input)).toEqual([R0_BUILDER_CODE]);
      expect(decodeFunctionData({ abi: ANCHOR_ABI, data: tx.input }).args).toEqual([root, 4]);
      expect(tx.input.length).toBe(2 + (4 + 64) * 2 + 29 * 2); // selector + two words + 29 suffix bytes
    });
  });
}
