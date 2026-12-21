// Key log heads of your own devices, exchanged through encrypted sync. Each device puts the signed head it last
// accepted into the sync data (a record of its own, review 97d); every device keeps the newest head it has seen from
// each other device and checks them against the log it verified itself. r0 cannot read or change sync data
// undetected; it can withhold a device's new heads, which shows: after 14 days without a newer head that device's
// line is a warning, and a device silent for 60 days is dropped from the comparison.
import * as vault from './vault.ts';
import { bytesToHex, randomBytes } from '../../../attest/src/bytes.ts';
import { encodeHead, decodeHead, compareHeads, type CompareResult } from '../../../attest/src/headCompare.ts';
import type { KeyLogEntry, KeyLogHead } from '../../../attest/src/tlog.ts';
import type { Check } from '../../../attest/src/types.ts';

export const DEVICES_LABEL = 'Your other devices saw the same key log';
const MINE = 'keylog-my-head', OTHERS = 'keylog-device-heads', ID = 'device-id';
export interface DeviceHead { id: string; at: string; code: string }

export async function deviceId(): Promise<string> {
  return (await vault.update<string>(ID, (id) => (id ? undefined : bytesToHex(randomBytes(8)))))!;
}

/** This device's entry for the sync data (undefined until it has accepted a head). */
export async function myHead(): Promise<DeviceHead | undefined> {
  if (!vault.isUnlocked()) return undefined;
  const h = await vault.get<KeyLogHead>(MINE);
  return h ? { id: await deviceId(), at: h.at, code: encodeHead(h) } : undefined;
}
export async function others(): Promise<DeviceHead[]> { return (await vault.get<DeviceHead[]>(OTHERS)) ?? []; }
/** Changes the list of other devices' heads with no other change in between (see vault.update). */
export function updateOthers(change: (list: DeviceHead[]) => DeviceHead[] | undefined) { return vault.update<DeviceHead[]>(OTHERS, (l) => change(l ?? [])); }
export const validDeviceHead = (x: any): boolean => typeof x?.id === 'string' && /^[0-9a-f]{16}$/.test(x.id) && typeof x.at === 'string' && x.at.length <= 40 && typeof x.code === 'string' && !!decodeHead(x.code);

/** Pure (tested): one check from the comparisons with each other device. */
export const STALE_DAYS = 14, DROP_DAYS = 60;
export function summarizeDevices(results: { id: string; at: string; r: CompareResult }[], by = 'your browser', now = Date.now()): Check | undefined {
  results = results.filter((x) => !(now - Date.parse(x.at) > DROP_DAYS * 86400_000));
  if (!results.length) return undefined;
  const name = (x: { id: string; at: string }) => `device ${x.id.slice(0, 4)} (head of ${x.at.slice(0, 16).replace('T', ' ')})`;
  const split = results.filter((x) => x.r.status === 'split'), odd = results.filter((x) => x.r.status === 'invalid' || x.r.status === 'unproven');
  if (split.length) return { id: 'devices', label: DEVICES_LABEL, status: 'fail', detail: `r0 showed ${split.map(name).join(', ')} a different log: ${split[0].r.detail}`, by };
  if (odd.length) return { id: 'devices', label: DEVICES_LABEL, status: 'warn', detail: odd.map((x) => `${name(x)}: ${x.r.detail}`).join('; '), by };
  const stale = results.filter((x) => now - Date.parse(x.at) > STALE_DAYS * 86400_000);
  if (stale.length) return { id: 'devices', label: DEVICES_LABEL, status: 'warn', detail: `no newer key log head from ${stale.map(name).join(', ')} for over ${STALE_DAYS} days: either that device was not used, or r0 is withholding its new heads (open r0 on it to check); devices silent for ${DROP_DAYS} days are no longer compared`, by };
  return { id: 'devices', label: DEVICES_LABEL, status: 'pass', detail: `${results.length} other device${results.length === 1 ? '' : 's'}: ${results.map((x) => `${name(x)} ${x.r.status === 'same' ? 'same' : x.r.status === 'older' ? 'earlier state' : 'later state'}`).join(', ')}`, by };
}

/** Saves the head this device just accepted and compares the heads of your other devices with it. */
export async function devicesCheck(p: { head: KeyLogHead; entries: KeyLogEntry[]; signer: string; verifySig: (m: string, s: string, a: string) => Promise<boolean>; proof: (a: number, b: number) => Promise<string[]> }): Promise<Check | undefined> {
  if (!vault.isUnlocked()) return undefined;
  await vault.put(MINE, p.head);
  const me = await deviceId();
  const list = (await others()).filter((x) => x.id !== me && validDeviceHead(x));
  const results: { id: string; at: string; r: CompareResult }[] = [];
  for (const x of list.slice(0, 20)) results.push({ id: x.id, at: x.at, r: await compareHeads({ mine: { head: p.head, entries: p.entries }, code: x.code, signer: p.signer, verifySig: p.verifySig, proof: p.proof }) });
  return summarizeDevices(results);
}
