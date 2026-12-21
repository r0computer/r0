// r0-testnet-deploy: checks the testnet key's Base Sepolia balance and deploys r0's contracts once it is funded.
// Run by scripts/deploy.sh on every deploy; the gateway runs the same check every hour. Prints one line, never the key.
// Exit 0 for deployed/already/waiting (waiting is the normal state until funding), 1 otherwise.
// `--mainnet` (MAIN1, by hand only): deploys on Base mainnet with the key in mainnet.env, owner = the owner's wallet,
// operator = that key, within the daily spend limit (.data/mainnet-spend.json).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { autoDeploy, describeDeploy, MAINNET_OWNER, MAINNET_OPERATOR } from './testnetDeploy.ts';
import { SpendGuard } from './spendGuard.ts';
import { privateKeyToAccount } from 'viem/accounts';
import type { Hex } from 'viem';

const HOME = os.homedir();
const secrets = process.env.R0_SECRETS ?? path.join(HOME, 'work/.secrets');
const env: Record<string, string> = {};
const mainnet = process.argv.includes('--mainnet');
try {
  for (const l of fs.readFileSync(path.join(secrets, mainnet ? 'mainnet.env' : 'testnet.env'), 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/); if (m) env[m[1]] = m[2]; }
} catch { /* no key file */ }
const data = process.env.R0_DATA ?? path.join(HOME, 'work/chat/.data');
if (mainnet) {
  const key = env.MAINNET_ANCHOR_KEY as Hex | undefined;
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key) || privateKeyToAccount(key).address !== MAINNET_OPERATOR) { console.log('mainnet: the key in mainnet.env is missing or is not the agreed hot wallet'); process.exit(1); }
  const r = await autoDeploy({
    privateKey: key, network: 'base', mainnet: true, owner: MAINNET_OWNER, operator: MAINNET_OPERATOR,
    guard: new SpendGuard(path.join(data, 'mainnet-spend.json')),
    deploymentsDir: process.env.R0_DEPLOYMENTS ?? path.join(HOME, 'work/chat/contracts/deployments'),
    rpc: process.env.R0_BASE_MAINNET_RPC,
  });
  console.log(`mainnet: ${describeDeploy(r)}`);
  if (r.state === 'deployed' || r.state === 'already') console.log(JSON.stringify(r.deployment));
  process.exit(r.state === 'deployed' || r.state === 'already' ? 0 : 1);
}
const r = await autoDeploy({
  privateKey: env.TESTNET_PRIVATE_KEY as Hex | undefined,
  deploymentsDir: process.env.R0_DEPLOYMENTS ?? path.join(HOME, 'work/chat/contracts/deployments'),
  rpc: process.env.R0_BASE_RPC,
});
try { fs.mkdirSync(data, { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(data, 'testnet.json'), JSON.stringify({ checkedAt: new Date().toISOString(), state: r.state, line: describeDeploy(r) }) + '\n'); } catch { /* status only */ }
console.log(`testnet: ${describeDeploy(r)}`);
process.exitCode = ['deployed', 'already', 'waiting'].includes(r.state) ? 0 : 1;
