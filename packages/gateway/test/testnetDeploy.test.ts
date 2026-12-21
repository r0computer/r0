// Auto-deploy on a throwaway local anvil chain that claims chain id 84532 (no fork, no network access).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPublicClient, createWalletClient, http, encodeDeployData, parseAbi, type Hex, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { autoDeploy, describeDeploy, MAINNET_OWNER } from '../src/testnetDeploy.ts';
import { SpendGuard } from '../src/spendGuard.ts';
import { R0ReceiptAnchor_V1_RUNTIME, R0AttestationRegistry_V1_RUNTIME } from '../src/contractCodeV1.ts';
import { detectChain, ANCHOR_ABI } from '../src/chain.ts';
import { R0AttestationRegistry_RUNTIME, R0ReceiptAnchor_BYTECODE } from '../src/contractCode.ts';

const ANVIL = [path.join(os.homedir(), '.foundry/bin/anvil'), '/usr/local/bin/anvil'].find((p) => fs.existsSync(p));
const DCAP: Address = '0x0000000000000000000000000000000000000dca';

async function startAnvil(port: number, chainId: number): Promise<ChildProcess> {
  const p = spawn(ANVIL!, ['--host', '127.0.0.1', '--port', String(port), '--chain-id', String(chainId), '--base-fee', '1000000', '--silent'], { stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' }); if (r.ok) return p; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  p.kill(); // never leave a stray chain running (it once took a port another test run needed)
  throw new Error('anvil did not start');
}

describe.skipIf(!ANVIL)('testnet auto-deploy', () => {
  const port = 18600 + Math.floor(Math.random() * 150); // 18600..18750: below the demo stack's 18787
  const rpc = `http://127.0.0.1:${port}`;
  let anvil: ChildProcess, wrong: ChildProcess;
  const pub = () => createPublicClient({ transport: http(rpc) });
  const rpcCall = (method: string, params: unknown[]) => fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then((r) => r.json());
  const fund = (a: Address, wei: bigint) => rpcCall('anvil_setBalance', [a, '0x' + wei.toString(16)]);
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0-deploy-'));

  beforeAll(async () => { [anvil, wrong] = await Promise.all([startAnvil(port, 84532), startAnvil(port + 1, 8453)]); }, 30_000);
  afterAll(() => { anvil?.kill(); wrong?.kill(); });

  it('waits without sending anything until the key holds enough, then deploys once and is idempotent', async () => {
    const dir = tmp();
    const pk = generatePrivateKey();
    const me = privateKeyToAccount(pk).address;
    expect((await autoDeploy({ deploymentsDir: dir, rpc })).state).toBe('no-key');

    const w1 = await autoDeploy({ privateKey: pk, deploymentsDir: dir, rpc, dcapVerifier: DCAP });
    expect(w1.state).toBe('waiting');
    if (w1.state !== 'waiting') return;
    expect(w1.balanceWei).toBe('0');
    expect(describeDeploy(w1)).toMatch(/^not funded: 0x[0-9a-fA-F]{40} has 0\.000000 ETH, needs /);
    expect(describeDeploy(w1)).not.toContain(pk.slice(2));
    expect(fs.readdirSync(dir)).toEqual([]); // no lock, no pending file left behind

    await fund(me, BigInt(w1.needWei) - 1n);
    expect((await autoDeploy({ privateKey: pk, deploymentsDir: dir, rpc, dcapVerifier: DCAP })).state).toBe('waiting');
    expect(await pub().getTransactionCount({ address: me })).toBe(0);

    await fund(me, BigInt(w1.needWei) * 2n);
    const d = await autoDeploy({ privateKey: pk, deploymentsDir: dir, rpc, dcapVerifier: DCAP });
    expect(d.state).toBe('deployed');
    if (d.state !== 'deployed') return;
    expect(fs.readdirSync(dir)).toEqual(['base-sepolia.json']);
    const file = JSON.parse(fs.readFileSync(path.join(dir, 'base-sepolia.json'), 'utf8'));
    expect(file).toMatchObject({ network: 'base-sepolia', chainId: 84532, deployer: me, registry: d.deployment.registry, anchor: d.deployment.anchor });
    expect((await pub().getBytecode({ address: d.deployment.registry }))!.toLowerCase()).toBe(R0AttestationRegistry_RUNTIME.toLowerCase());
    expect(await pub().getTransactionCount({ address: me })).toBe(2);

    const again = await autoDeploy({ privateKey: pk, deploymentsDir: dir, rpc, dcapVerifier: DCAP });
    expect(again.state).toBe('already');
    expect(await pub().getTransactionCount({ address: me })).toBe(2);

    // The gateway's chain detection now picks the public chain and can anchor with the same key.
    const chain = await detectChain({ privateKey: pk, deploymentsDir: dir, baseRpc: rpc });
    expect(chain.info.network).toBe('base-sepolia');
    expect(chain.writable).toBe(true);
    const root = ('0x' + 'ab'.repeat(32)) as Hex;
    await chain.anchorRoot(root, 3);
    expect(await pub().readContract({ address: d.deployment.anchor, abi: ANCHOR_ABI, functionName: 'anchoredAt', args: [root] })).toBeGreaterThan(0n);
  }, 60_000);

  it('resumes a half-finished deployment instead of paying twice', async () => {
    const dir = tmp();
    const pk = generatePrivateKey();
    const account = privateKeyToAccount(pk);
    await fund(account.address, 10n ** 18n);
    // A run that crashed after sending the anchor deployment: its tx hash is in the pending file.
    const wallet = createWalletClient({ transport: http(rpc), account });
    const data = encodeDeployData({ abi: parseAbi(['constructor(address owner_, address anchorer_)']), bytecode: R0ReceiptAnchor_BYTECODE as Hex, args: [account.address, account.address] });
    const tx = await wallet.sendTransaction({ data, to: null, chain: null } as any);
    fs.writeFileSync(path.join(dir, 'base-sepolia.pending.json'), JSON.stringify({ deployer: account.address, anchorTx: tx }));
    const d = await autoDeploy({ privateKey: pk, deploymentsDir: dir, rpc, dcapVerifier: DCAP });
    expect(d.state).toBe('deployed');
    if (d.state !== 'deployed') return;
    expect(d.deployment.txs!.anchor).toBe(tx);
    expect(await pub().getTransactionCount({ address: account.address })).toBe(2); // only the registry was added
    expect(fs.existsSync(path.join(dir, 'base-sepolia.pending.json'))).toBe(false);
  }, 60_000);

  it('forgets a transaction the node never saw, so the next run sends it again', async () => {
    const dir = tmp();
    const pk = generatePrivateKey();
    const me = privateKeyToAccount(pk).address;
    await fund(me, 10n ** 18n);
    const ghost = ('0x' + '11'.repeat(32)) as Hex;
    fs.writeFileSync(path.join(dir, 'base-sepolia.pending.json'), JSON.stringify({ deployer: me, registryTx: ghost }));
    const e = await autoDeploy({ privateKey: pk, deploymentsDir: dir, rpc, dcapVerifier: DCAP, timeoutMs: 1500 });
    expect(e.state).toBe('error');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'base-sepolia.pending.json'), 'utf8')).registryTx).toBeUndefined();
    expect((await autoDeploy({ privateKey: pk, deploymentsDir: dir, rpc, dcapVerifier: DCAP })).state).toBe('deployed');
  }, 60_000);

  it('refuses any chain but Base Sepolia, a held lock, a pending file of another key, and a stale deployment file', async () => {
    const pk = generatePrivateKey();
    const me = privateKeyToAccount(pk).address;
    const onWrong = await autoDeploy({ privateKey: pk, deploymentsDir: tmp(), rpc: `http://127.0.0.1:${port + 1}` });
    expect(onWrong).toMatchObject({ state: 'refused' });

    await fund(me, 10n ** 18n);
    const locked = tmp();
    fs.writeFileSync(path.join(locked, 'base-sepolia.lock'), '');
    expect((await autoDeploy({ privateKey: pk, deploymentsDir: locked, rpc })).state).toBe('busy');

    const other = tmp();
    fs.writeFileSync(path.join(other, 'base-sepolia.pending.json'), JSON.stringify({ deployer: '0x000000000000000000000000000000000000beef' }));
    expect((await autoDeploy({ privateKey: pk, deploymentsDir: other, rpc })).state).toBe('refused');

    const stale = tmp();
    fs.writeFileSync(path.join(stale, 'base-sepolia.json'), JSON.stringify({ network: 'base-sepolia', chainId: 84532, registry: '0x' + '22'.repeat(20), anchor: '0x' + '33'.repeat(20) }));
    expect((await autoDeploy({ privateKey: pk, deploymentsDir: stale, rpc })).state).toBe('refused');
    expect(await pub().getTransactionCount({ address: me })).toBe(0);
  }, 60_000);

  it('recognises the Base Sepolia contracts of 2026-12-20 (before MAIN1 roles) as deployed', async () => {
    const dir = tmp();
    const pk = generatePrivateKey();
    const reg = '0x' + '44'.repeat(20), anc = '0x' + '55'.repeat(20);
    await rpcCall('anvil_setCode', [reg, R0AttestationRegistry_V1_RUNTIME]);
    await rpcCall('anvil_setCode', [anc, R0ReceiptAnchor_V1_RUNTIME]);
    fs.writeFileSync(path.join(dir, 'base-sepolia.json'), JSON.stringify({ network: 'base-sepolia', chainId: 84532, registry: reg, anchor: anc }));
    expect((await autoDeploy({ privateKey: pk, deploymentsDir: dir, rpc })).state).toBe('already');
  });

  it('Base mainnet: only by hand, owner from the constructor, operator = the key, within the daily limit', async () => {
    const main = `http://127.0.0.1:${port + 1}`; // the anvil that claims 8453
    const mpub = createPublicClient({ transport: http(main) });
    const pk = generatePrivateKey();
    const me = privateKeyToAccount(pk).address;
    await fetch(main, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'anvil_setBalance', params: [me, '0xde0b6b3a7640000'] }) });
    const dir = tmp();
    const guard = new SpendGuard(path.join(dir, 'spend.json'));
    const base = { privateKey: pk, deploymentsDir: dir, rpc: main, network: 'base' as const };
    expect(await autoDeploy(base)).toMatchObject({ state: 'refused', reason: expect.stringContaining('by hand') });
    expect(await autoDeploy({ ...base, mainnet: true, owner: MAINNET_OWNER, operator: me })).toMatchObject({ state: 'refused', reason: expect.stringContaining('spend guard') });
    expect(await autoDeploy({ ...base, mainnet: true, owner: MAINNET_OWNER, operator: MAINNET_OWNER, guard })).toMatchObject({ state: 'refused', reason: expect.stringContaining('operator') });
    // On Base Sepolia's chain it refuses the mainnet network.
    expect((await autoDeploy({ ...base, rpc, mainnet: true, owner: MAINNET_OWNER, operator: me, guard })).state).toBe('refused');
    // A day already spent: nothing is sent.
    const full = new SpendGuard(path.join(dir, 'full.json'));
    full.record('0xold', 2_000_000_000_000_000n, 'anchor');
    expect(await autoDeploy({ ...base, mainnet: true, owner: MAINNET_OWNER, operator: me, guard: full })).toMatchObject({ state: 'refused', reason: expect.stringContaining('limit') });
    expect(await mpub.getTransactionCount({ address: me })).toBe(0);

    const d = await autoDeploy({ ...base, mainnet: true, owner: MAINNET_OWNER, operator: me, guard });
    expect(d.state).toBe('deployed');
    if (d.state !== 'deployed') return;
    expect(fs.existsSync(path.join(dir, 'base.json'))).toBe(true);
    expect(d.deployment).toMatchObject({ network: 'base', chainId: 8453, owner: MAINNET_OWNER, operator: me });
    const roles = parseAbi(['function owner() view returns (address)', 'function anchorers(address) view returns (bool)', 'function attesters(address) view returns (bool)', 'function dcap() view returns (address)']);
    expect(await mpub.readContract({ address: d.deployment.anchor, abi: roles, functionName: 'owner' })).toBe(MAINNET_OWNER);
    expect(await mpub.readContract({ address: d.deployment.registry, abi: roles, functionName: 'owner' })).toBe(MAINNET_OWNER);
    expect(await mpub.readContract({ address: d.deployment.anchor, abi: roles, functionName: 'anchorers', args: [me] })).toBe(true);
    expect(await mpub.readContract({ address: d.deployment.registry, abi: roles, functionName: 'dcap' })).toBe('0x0000000000000000000000000000000000000000');
    expect(guard.entries().map((e) => e.what)).toEqual(['deploy registry', 'deploy anchor']);
    expect(guard.spentToday()).toBeGreaterThan(0n);
    expect((await autoDeploy({ ...base, mainnet: true, owner: MAINNET_OWNER, operator: me, guard })).state).toBe('already');
    expect(await mpub.getTransactionCount({ address: me })).toBe(2);

    // The gateway's chain: picks Base mainnet when base.json, the hot key and the guard are there; prices each send.
    const todo = path.join(dir, 'OWNER_TODO.md');
    const chain = await detectChain({ deploymentsDir: dir, mainnet: { privateKey: pk, rpc: main, guard, ownerTodo: todo } });
    expect(chain.info).toMatchObject({ network: 'base', chainId: 8453, anchor: d.deployment.anchor });
    expect(await detectChain({ deploymentsDir: dir, mainnet: { privateKey: generatePrivateKey(), rpc: main, guard } })).toMatchObject({ info: { network: 'none' } }); // not the operator in base.json
    const before = guard.spentToday();
    const root = ('0x' + '77'.repeat(32)) as Hex;
    await chain.anchorRoot(root, 3);
    expect(await mpub.readContract({ address: d.deployment.anchor, abi: ANCHOR_ABI, functionName: 'anchoredAt', args: [root] })).toBeGreaterThan(0n);
    expect(guard.entries().at(-1)).toMatchObject({ what: 'anchor' });
    expect(guard.spentToday()).toBeGreaterThan(before);
    // A day at the limit: nothing is sent, the owner gets one note, the batch can go later.
    const tight = new SpendGuard(path.join(dir, 'tight.json'));
    tight.record('0xearlier', tight.limitWei - 1000n, 'anchor');
    const capped = await detectChain({ deploymentsDir: dir, mainnet: { privateKey: pk, rpc: main, guard: tight, ownerTodo: todo } });
    const n = await mpub.getTransactionCount({ address: me });
    await expect(capped.anchorRoot(('0x' + '78'.repeat(32)) as Hex, 1)).rejects.toThrow(/daily spend limit/);
    await expect(capped.anchorRoot(('0x' + '79'.repeat(32)) as Hex, 1)).rejects.toThrow(/daily spend limit/);
    expect(await mpub.getTransactionCount({ address: me })).toBe(n);
    expect(fs.readFileSync(todo, 'utf8').match(/the daily limit stopped a transaction/g)).toHaveLength(1);
  }, 60_000);

  it('the embedded bytecode matches the compiled contracts', () => {
    if (!fs.existsSync('contracts/out/R0ReceiptAnchor.sol/R0ReceiptAnchor.json')) return;
    const art = JSON.parse(fs.readFileSync('contracts/out/R0ReceiptAnchor.sol/R0ReceiptAnchor.json', 'utf8'));
    expect(R0ReceiptAnchor_BYTECODE).toBe(art.bytecode.object);
  });
});
