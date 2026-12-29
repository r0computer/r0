// PHALA-shield: the Shielded record under a sealed Shielded answer. Its own look (not the Verified panel): it is a
// signed statement from r0's forwarder enclave about what went to the provider and what came back, not a check of the
// model. The checks were run on this device when the answer arrived (shieldSealedChat.ts).
import { useState } from 'preact/hooks';
import type { Msg } from '../lib/chats.ts';
import { RECORD_SAYS, RECORD_FAILED, RECORD_LIMITS } from '../../../attest/src/shieldRecordWords.ts';
import type { Icon as IconT } from './icons.tsx';
import { saveFile } from '../lib/download.ts';
import { localDateTime } from '../lib/localTime.ts';

const ICON = { pass: 'check', fail: 'cross', warn: 'alert', skip: 'dash' } as const;
const WORD = { pass: 'passed', fail: 'failed', warn: 'warning', skip: 'not checked' } as const;

/** `Icon` comes from the caller, so this file (loaded later) does not split the icon code out of the first screen. */
export function ShieldRecordBox({ r, Icon }: { r: NonNullable<Msg['shieldRecord']>; Icon: typeof IconT }) {
  const [open, setOpen] = useState(false);
  const save = () => saveFile(`r0-shielded-record-${(r.record?.rid ?? 'x').slice(0, 12)}.json`, new Blob([JSON.stringify({ record: r.record, salt: r.salt }, null, 2)], { type: 'application/json' }));
  return (
    <div class={`sh-record small ${r.ok ? 'ok' : 'bad'}`}>
      <button class="link sh-record-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={r.ok ? 'check' : 'cross'} size={12} label={r.ok ? 'passed' : 'failed'} /> Shielded record{r.ok ? '' : ': a check failed'}
      </button>
      {open && (
        <div class="sh-record-body">
          {r.ok ? <p>{RECORD_SAYS} <span class="muted">{RECORD_LIMITS}</span></p> : <p>{RECORD_FAILED}</p>/* NIGHT-45d: a failed record makes no claim */}
          <ul class="checks">
            {r.checks.map((c) => <li key={c.id} class={c.status}><span class="ic"><Icon name={ICON[c.status]} size={12} label={WORD[c.status]} /></span><div>{c.label}{c.detail && <div class="mono muted">{c.detail}</div>}</div></li>)}
          </ul>
          {r.record && <p class="muted">Provider {r.record.host}, model as reported "{r.record.model}", {localDateTime(r.record.at)}. Its hash goes into r0's next batch on Base.</p>}
          {r.record && <p><button class="link" onClick={save}>Download record</button> <span class="muted">With its salt. <code>r0 verify</code> checks the signature, the forwarder's build and the batch on Base; with the exact text sent and received (placeholders included) it checks the two hashes too.</span></p>}
        </div>
      )}
    </div>
  );
}
