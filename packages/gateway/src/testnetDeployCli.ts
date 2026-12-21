// r0-testnet-deploy: checks the testnet key's Base Sepolia balance and deploys r0's contracts once it is funded.
// Run by scripts/deploy.sh on every deploy; the gateway runs the same check every hour. Prints one line, never the key.
// Exit 0 for deployed/already/waiting (waiting is the normal state until funding), 1 otherwise.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { autoDeploy, describeDeploy } from './testnetDeploy.ts';
import type { Hex } from 'viem';

const HOME = os.homedir();
const secrets = process.env.R0_SECRETS ?? path.join(HOME, 'work/.secrets');
const env: Record<string, string> = {};
try {
  for (const l of fs.readFileSync(path.join(secrets, 'testnet.env'), 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/); if (m) env[m[1]] = m[2]; }
} catch { /* no key file */ }
const r = await autoDeploy({
  privateKey: env.TESTNET_PRIVATE_KEY as Hex | undefined,
  deploymentsDir: process.env.R0_DEPLOYMENTS ?? path.join(HOME, 'work/chat/contracts/deployments'),
  rpc: process.env.R0_BASE_RPC,
});
const data = process.env.R0_DATA ?? path.join(HOME, 'work/chat/.data');
try { fs.mkdirSync(data, { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(data, 'testnet.json'), JSON.stringify({ checkedAt: new Date().toISOString(), state: r.state, line: describeDeploy(r) }) + '\n'); } catch { /* status only */ }
console.log(`testnet: ${describeDeploy(r)}`);
process.exitCode = ['deployed', 'already', 'waiting'].includes(r.state) ? 0 : 1;
