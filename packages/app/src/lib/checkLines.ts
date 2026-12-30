// APP-look (app-look/screens2, Checked.html): the check sheet's first level in three lines, each shown only when it is
// true for this model at this moment. Pure, from the same check list as every other view of the checks; it changes
// nothing about what is sent (a failed check still stops sending, verify.ts decides that).
import type { Check } from '../../../attest/src/types.ts';
import { plainNote, plainTitle, TCB } from './plainChecks.ts'; // TCB: the same test as plainNote's, so both say the same

type C = Pick<Check, 'id' | 'status' | 'detail'> & { label?: string };
export type LineState = 'ok' | 'note' | 'fail';
/** `text` is what the first level shows; for a line with notes it is one short sentence (at most 12 words) and `long`
 *  holds today's full words, shown under "Every check, one by one" (APP-look four fixes (4)). */
export interface CheckLine { id: 'machine' | 'software' | 'key'; state: LineState; title: string; text: string; long?: string }
export interface CheckSummary { title: string; lines: CheckLine[] }

const MACHINE = ['quote', 'intel', 'amd', 'gpu', 'gpu-nonce', 'debug', 'fresh', 'nvswitch'];
const SOFTWARE = ['compose', 'mrtd', 'eventlog', 'measurement', 'code', 'containers', 'engine', 'engine-advisory', 'workload', 'weights', 'provenance', 'policy'];
const KEY = ['binding', 'e2ee', 'ohttp-key', 'tls'];
const TITLES = { machine: 'The machine is real', software: 'It runs the software it says it does', key: 'Only it can open your message' } as const;

const cap = (s: string) => s.replace(/^./, (x) => x.toUpperCase());
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
/** "a moment ago", "5 minutes ago", "2 hours ago": when the report was signed for this device. */
export function agoWords(at: string | undefined, now = Date.now()): string {
  const m = at ? Math.floor((now - Date.parse(at)) / 60_000) : 0;
  if (!(m >= 2)) return 'a moment ago';
  if (m < 60) return `${m} minutes ago`;
  const h = Math.floor(m / 60);
  return h === 1 ? 'an hour ago' : `${h} hours ago`;
}

/** One short sentence (at most 12 words) per check that is not fully shown. Each says the same as plainNote() for that
 *  check, shorter; plainNote's words stay one tap deeper. Unknown checks get a sentence that is true for any of them. */
export function shortNote(c: C): string {
  switch (c.id) {
    case 'containers': return c.status === 'skip' ? 'The provider can update helper software after start.' : 'Some helper software next to the model is not pinned.';
    case 'engine': case 'engine-advisory': return 'It does not say which version it runs.';
    case 'intel': return TCB.test(c.detail ?? '') ? 'Its Intel platform is missing security updates.' : 'Its Intel signature came with a warning.';
    case 'amd': return TCB.test(c.detail ?? '') ? 'Its AMD platform is missing security updates.' : 'Its AMD signature came with a warning.';
    case 'compose': return 'Its configuration was reported, not measured at start.';
    case 'workload': return 'The provider names the model; it is not measured.';
    case 'weights': return c.status === 'warn' ? 'It answers through an add-on on top of other weights.' : 'The provider names the weights; they are not proven.';
    case 'nvswitch': return 'The GPU interconnect is not checked with NVIDIA yet.';
    case 'binding': return c.status === 'skip' ? 'The key is checked once r0 can reach this provider.' : 'Part of this could not be fully checked.';
    case 'code': return 'The model code and weights are not measured.';
    case 'gpu': return 'The GPUs could not be checked.';
    case 'ohttp-key': return 'Its relay key could not be checked.';
  }
  return c.status === 'skip' ? 'Part of this was not checked.' : 'Part of this could not be fully checked.';
}
const NUM = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];

function line(id: CheckLine['id'], ids: string[], checks: C[], ok: string): CheckLine {
  const mine = checks.filter((c) => ids.includes(c.id));
  const bad = mine.filter((c) => c.status === 'fail');
  if (bad.length) return { id, state: 'fail', title: TITLES[id], text: cap(list(bad.map((c) => plainNote(c) ?? `${plainTitle(c)}: failed`))) + '.' };
  const open = mine.filter((c) => c.status !== 'pass');
  if (!mine.length) return { id, state: 'note', title: TITLES[id], text: 'This check did not run for this model.' };
  if (open.length) {
    const long = cap(list([...new Set(open.map((c) => plainNote(c) ?? `${plainTitle(c).replace(/^./, (x) => x.toLowerCase())}: not checked`))])) + '.';
    const shorts = [...new Set(open.map(shortNote))];
    const text = shorts.length === 1 ? shorts[0] : `${NUM[shorts.length] ?? shorts.length} parts of this were not fully checked.`;
    return { id, state: 'note', title: TITLES[id], text, long };
  }
  return { id, state: 'ok', title: TITLES[id], text: ok };
}

/** The three lines and the sheet's title for a finished check of a Verified model (not demo, not unreached). */
export function checkSummary(v: { state: string; checks?: C[]; verifiedAt?: string }, now = Date.now()): CheckSummary {
  const checks = v.checks ?? [];
  const pass = (id: string) => checks.some((c) => c.id === id && c.status === 'pass');
  const makers = [pass('intel') && 'Intel', pass('amd') && 'AMD', pass('gpu') && 'NVIDIA'].filter(Boolean) as string[];
  const lines = [
    line('machine', MACHINE, checks, makers.length ? `${list(makers)} signed its report ${agoWords(v.verifiedAt, now)}.` : `Its report was signed ${agoWords(v.verifiedAt, now)}.`),
    line('software', SOFTWARE, checks, pass('registry') ? 'Its fingerprint is on the list r0 publishes.' : 'Its fingerprint is the published one.'),
    line('key', KEY, checks, 'The key was made inside it. r0 doesn\u2019t have it.'),
  ];
  const failed = v.state === 'failed' || lines.some((l) => l.state === 'fail');
  return { title: failed ? 'Stopped' : lines.every((l) => l.state === 'ok') ? 'Checked by your device' : 'Checked, with notes', lines };
}
