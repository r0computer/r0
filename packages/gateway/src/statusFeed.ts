// Atom feed (RFC 4287) of r0's status events, so people and tools can follow attestation history without visiting:
// every change of a target's result (for example verified -> failed, failed -> verified) and every change in its
// measured software (enclave measurement, compose, deploy, engine, release, firmware) and in Intel's verdict on its
// platform (TCB status, evaluation, advisories), and (item 150) every new entry in each enclave instance's attested deploy log
// or a log that does not continue the one seen before. Built from the status file only.
import type { StatusTarget } from './statusWatch.ts';

// APP-rest point 5: the words of the status page and the model list (attest/src/oneWord.ts), lower case
import { resultWord } from '../../attest/src/oneWord.ts';
const word = (p: { state: string; notes?: boolean }) => resultWord(p.state, p.notes).word.toLowerCase();
const WHAT: Record<string, string> = { measurement: 'enclave measurement', compose: 'container configuration (compose)', deploy: 'latest deployed code', engine: 'inference software', release: 'code release', gpu: 'GPU firmware (driver, VBIOS)', tdx: 'TDX module (version, MRSEAM)', snp: 'AMD SEV-SNP firmware and TCB', intel: 'Intel verdict (TCB status, evaluation, advisories)' };
export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '');

/** An instance key is "app id:instance id"; the app id is the same for every instance of a model, so the short form is
 *  the start of the instance id. */
export const shortInstance = (k: string) => { const i = k.lastIndexOf(':'); return (i >= 0 ? k.slice(i + 1) : k).slice(0, 12) || k.slice(0, 12); };

const MAX_LOG_PER_TARGET = 20;

/** card: the target's id; the entry links to its card on the status page (#/status/st-<id>, APP-rest: the cards sit
 *  behind lines now, so a link to the page alone would not show the card). */
export interface FeedEntry { id: string; t: string; title: string; summary: string; card?: string }
/** The same id as cardId() in the app's lib/status.ts. */
export const feedCard = (id: string) => `st-${id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;

export function feedEntries(targets: StatusTarget[], max = 100): FeedEntry[] {
  const out: FeedEntry[] = [];
  for (const x of targets) {
    const pts = [...x.points].sort((a, b) => a.t.localeCompare(b.t));
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      // a change of word is a change (verified, with notes -> partly verified), also within "degraded"; an old point
      // without the notes flag next to a new one with it is not (the flag is new, the result may be the same)
      if (a.state === b.state && (a.notes === b.notes || a.notes === undefined || b.notes === undefined)) continue;
      out.push({
        id: `tag:r0.computer,2026:status/${encodeURIComponent(x.id)}/${b.t}/state`, t: b.t,
        title: `${x.name}: ${word(b)} (was ${word(a)})`,
        summary: `r0's check of ${x.name} (${x.provider}) changed from ${word(a)} to ${word(b)}.${b.why ? ` Reason: ${b.why}.` : ''}${b.m ? ` Measurement ${b.m}….` : ''}`,
      });
    }
    for (const c of x.changes ?? []) {
      out.push({
        id: `tag:r0.computer,2026:status/${encodeURIComponent(x.id)}/${c.t}/${c.what}`, t: c.t,
        title: `${x.name}: ${WHAT[c.what] ?? c.what} changed`,
        summary: `The ${WHAT[c.what] ?? c.what} of ${x.name} (${x.provider}) changed from ${c.from} to ${c.to}, as proven by its attestation.`,
      });
    }
    for (const e of (x.logEvents ?? []).slice(-MAX_LOG_PER_TARGET)) { // review 151: one busy target cannot push the others out
      const inst = shortInstance(e.instance);
      out.push(e.kind === 'grew' ? {
        id: `tag:r0.computer,2026:status/${encodeURIComponent(x.id)}/${e.t}/deploy-log/${encodeURIComponent(e.instance)}/${e.count}`, t: e.t,
        title: `${x.name}: ${e.addedCount === 1 ? 'new deploy entry' : `${e.addedCount} new deploy entries`} on instance ${inst}`,
        summary: `The attested deploy log of enclave instance ${inst} of ${x.name} (${x.provider}) grew from ${e.count - (e.addedCount ?? 0)} to ${e.count} entries since r0's check at ${e.since}. What the provider started after boot is not in the boot measurement; it is in this log, signed in the enclave's quote.${(e.added ?? []).length ? ` ${(e.addedCount ?? 0) > (e.added ?? []).length ? `The last ${(e.added ?? []).length}` : 'The new entries'}, as the provider wrote them (not reviewed by r0): ${(e.added ?? []).map((a) => `"${a}"`).join('; ')}` : ''}`,
      } : {
        id: `tag:r0.computer,2026:status/${encodeURIComponent(x.id)}/${e.t}/deploy-log/${encodeURIComponent(e.instance)}/restart`, t: e.t,
        title: `${x.name}: deploy log of instance ${inst} does not continue`,
        summary: `The attested deploy log of enclave instance ${inst} of ${x.name} (${x.provider}) does not continue the one r0 saw at ${e.since} (${e.before} entries then, ${e.count} now). Entries were removed or rewritten, or the log was started again.${e.repeats ? ` Seen ${e.repeats} times within a day, last at ${e.last}.` : ''}`,
      });
    }
  }
  return out.map((e) => ({ ...e, card: e.card ?? feedCard(decodeURIComponent(e.id.split('/')[1] ?? '')) })).sort((a, b) => b.t.localeCompare(a.t)).slice(0, max);
}

export function statusFeed(targets: StatusTarget[], o: { updated?: string; base: string; now?: string }): string {
  const entries = feedEntries(targets);
  const updated = entries[0]?.t ?? o.updated ?? o.now ?? new Date().toISOString();
  const page = `${o.base}/#/status`;
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>tag:r0.computer,2026:status</id>
  <title>r0 attestation status</title>
  <subtitle>Changes in r0's checks of each enclave: results and measured software. r0's own observations; check yourself in the app.</subtitle>
  <link rel="alternate" type="text/html" href="${esc(page)}"/>
  <link rel="self" type="application/atom+xml" href="${esc(o.base)}/api/status/feed.xml"/>
  <updated>${esc(updated)}</updated>
  <author><name>r0</name></author>
${entries.map((e) => `  <entry>
    <id>${esc(e.id)}</id>
    <title>${esc(e.title)}</title>
    <updated>${esc(e.t)}</updated>
    <link rel="alternate" type="text/html" href="${esc(e.card ? `${page}/${e.card}` : page)}"/>
    <summary>${esc(e.summary)}</summary>
  </entry>`).join('\n')}
</feed>
`;
}
