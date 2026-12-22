// TDX quotes through the kernel's configfs-tsm interface (Linux 6.7+), shared by r0-enclave and r0-forwarder.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes as nodeRandom } from 'node:crypto';

export const TSM = '/sys/kernel/config/tsm/report';
/** TDX quote through configfs-tsm (Linux 6.7+). */
export async function tsmQuote(reportData: Uint8Array): Promise<Uint8Array> {
  const dir = path.join(TSM, 'r0-' + nodeRandom(6).toString('hex'));
  fs.mkdirSync(dir);
  try {
    fs.writeFileSync(path.join(dir, 'inblob'), reportData);
    const provider = fs.readFileSync(path.join(dir, 'provider'), 'utf8').trim();
    if (provider !== 'tdx_guest') throw new Error('not a TDX guest: ' + provider);
    return new Uint8Array(fs.readFileSync(path.join(dir, 'outblob')));
  } finally { fs.rmdirSync(dir); }
}
