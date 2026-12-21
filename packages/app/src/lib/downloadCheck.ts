// Item 103: checks a downloaded r0 file (the command line r0.mjs or the relay r0-relay.mjs) in the browser: its
// SHA-256 must be a `download` entry of r0's public key log, which the browser verifies first (keyLog.ts). The file
// itself never leaves the device.
import { bytesToHex } from '../../../attest/src/bytes.ts';
import type { Check } from '../../../attest/src/types.ts';
import { loadConfig } from './api.ts';
import { keyLogCheck, lastKeyLog } from './keyLog.ts';

export const DOWNLOAD_LABEL = 'This file is a download r0 published in its public key log';

export async function checkDownload(name: string, bytes: Uint8Array): Promise<{ sha256: string; checks: Check[] }> {
  const sha256 = bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)));
  const log = await keyLogCheck(await loadConfig(), true);
  const last = lastKeyLog(), entries = last?.entries;
  // Review 105a: a contradiction from your other devices or a witness means r0 may show different people different
  // logs; then no file is accepted from it.
  const split = [last?.devices, last?.witness].find((c) => c?.status === 'fail');
  const hit = log.status !== 'fail' && !split && entries ? entries.find((e) => e.kind === 'download' && e.value === sha256) : undefined;
  const check: Check = {
    id: 'download', label: DOWNLOAD_LABEL, by: 'your browser', status: hit ? 'pass' : 'fail',
    detail: split ? `${split.label}: ${split.detail ?? 'failed'}; a file cannot be checked against a log that was contradicted`
      : log.status === 'fail' || !entries ? `the key log could not be checked (${log.detail ?? 'unavailable'}), so ${name} cannot be checked against it`
      : hit ? `SHA-256 ${sha256} logged ${hit.at}${hit.note ? ` as ${hit.note}` : ''}` : `SHA-256 ${sha256} is not in r0's public key log: do not run this file`,
  };
  return { sha256, checks: [log, ...(split ? [split] : []), check] };
}
