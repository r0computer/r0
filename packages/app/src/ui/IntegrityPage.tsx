import { CODE_FIELD } from '../lib/typing.ts';
import { Mark } from './Brand.tsx';
// "Verify this app": re-hashes the files this browser loaded and compares them with the build manifest.
import { useEffect, useState } from 'preact/hooks';
import { Icon } from './icons.tsx';
import { Checks } from './Badge.tsx';
import { verifyApp, loadedPaths, type BuildManifest, type IntegrityCheck } from '../lib/integrity.ts';
import { keyLogCheck, lastKeyLog } from '../lib/keyLog.ts';
import type { Config } from '../lib/api.ts';
import type { Check } from '../../../attest/src/types.ts';
import { encodeHead, compareHeads, type CompareResult } from '../../../attest/src/headCompare.ts';
import type { KeyLogEntry, KeyLogHead } from '../../../attest/src/tlog.ts';
import { ohttp } from '../lib/api.ts';
import { ohttpJson } from '../../../attest/src/client.ts';
import { copyText } from './md.tsx';
import { PageRows, usePageRow } from './PageParts.tsx';

import { advisoryTable, lineName, hex } from '../../../attest/src/advisories.ts';
import { ENGINE_ADVISORIES, REVIEWED as ENGINE_REVIEWED, advisoryUrl } from '../../../attest/src/engineAdvisories.ts';

const ROWS = [{ id: 'root', name: 'Root hash and source commit' }, { id: 'every', name: 'Check every file' }, { id: 'keylog', name: 'Public key log' }, { id: 'compare', name: 'Compare with someone else' }, { id: 'entries', name: 'All entries' }, { id: 'checks', name: 'What this page checks' }];

/** Compare this device's key log head with someone else's (or another device's). */
function HeadCompare({ cfg, head, entries, bare }: { cfg: Config; head: KeyLogHead; entries: KeyLogEntry[]; /** in its own sheet: the sheet has the title */ bare?: boolean }) {
  const mine = encodeHead(head);
  const [copied, setCopied] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<CompareResult>();
  const compare = async () => {
    setBusy(true); setRes(undefined);
    try {
      const { verifyMessage } = await import('viem');
      const o = ohttp(cfg);
      setRes(await compareHeads({
        mine: { head, entries }, code, signer: cfg.receiptSigner,
        verifySig: (message, signature, address) => verifyMessage({ address: address as `0x${string}`, message, signature: signature as `0x${string}` }),
        proof: async (first, second) => {
          const r = await ohttpJson(o, 'GET', `/keylog/consistency?first=${first}&second=${second}`);
          if (r.status !== 200) throw new Error(`status ${r.status}`);
          return r.data?.proof;
        },
      }));
    } finally { setBusy(false); }
  };
  const cls = !res ? '' : res.status === 'split' ? 'bad' : res.status === 'invalid' || res.status === 'unproven' ? 'warn' : 'ok';
  const word: Record<CompareResult['status'], string> = { same: 'Same log', older: 'Same log (theirs is older)', newer: 'Same log (theirs is newer)', split: 'Different logs', invalid: 'Not a valid head', unproven: 'Not proven' };
  return (
    <div class="head-compare">
      {!bare && <h3>Compare with someone else</h3>}
      <p>Witnesses are not running yet, but people can compare directly. Send your head code to someone (or copy it to your other device), and paste theirs below. Your device checks that both are states of one log that only grows. If r0 signed two different logs, the two codes together prove it.</p>
      <p class="small">Your head code:</p>
      <p class="mono wrap small head-code">{mine}</p>
      <button class="btn ghost" onClick={async () => { if (await copyText(mine)) { setCopied(true); setTimeout(() => setCopied(false), 1500); } }}>{copied ? 'Copied' : 'Copy your head code'}</button>
      <label class="small" for="head-other">Their head code</label>
      <textarea id="head-other" {...CODE_FIELD} rows={3} class="mono small" value={code} onInput={(e) => setCode((e.target as HTMLTextAreaElement).value)} placeholder="r0head1:…" />
      <button class="btn" disabled={busy || !code.trim()} onClick={compare}>{busy ? 'Comparing…' : 'Compare'}</button>
      {res && <p class={`compare-result ${cls}`} role="status"><b>{word[res.status]}.</b> {res.detail}</p>}
    </div>
  );
}

export function IntegrityPage({ cfg }: { cfg?: Config }) {
  const [open, setOpen] = usePageRow('integrity', [...ROWS.map((r) => r.id), 'advisories']);
  const [kl, setKl] = useState<Check>();
  useEffect(() => { if (cfg) keyLogCheck(cfg, true).then(setKl).catch(() => {}); }, [cfg]);
  const log = kl ? lastKeyLog() : undefined;
  const [res, setRes] = useState<{ manifest?: BuildManifest; checks: IntegrityCheck[]; all: boolean }>();
  const [busy, setBusy] = useState(false);
  const run = async (all: boolean) => {
    setBusy(true);
    let paths = loadedPaths();
    if (all) {
      const m = await fetch('/build-manifest.json', { cache: 'no-store' }).then((r) => r.json()).catch(() => undefined);
      if (m) paths = Object.keys(m.files);
    }
    const r = await verifyApp(paths);
    setRes({ ...r, all }); setBusy(false);
  };
  useEffect(() => { run(false); }, []);
  const ok = res && res.checks.length > 1 && !res.checks.some((c) => c.status === 'fail');
  const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '';
  // APP-rest point 3 (owner, 30 December): the result first and large, like the See how sheet, then the checks with one
  // line each, then rows that open today's words and tools, word for word. In the preview this says "Something does not
  // match" (the preview build is not published): that is right.
  const row = open === 'advisories' ? 'checks' : open;
  const lines = res ? [...res.checks, ...(kl ? [kl] : [])] : [];
  const pages: Record<string, { title: string; body: () => any }> = {
    root: { title: 'Root hash and source commit', body: () => res ? <>
        {res.manifest && <dl class="kv small">
          <dt>Root hash</dt><dd class="mono wrap">{res.manifest.root}</dd>
          <dt>Source commit</dt><dd><span class="mono wrap">{res.manifest.commit || 'not recorded'}</span> <span class="small muted">(r0's own numbering; in the <a href="https://github.com/r0computer/r0/commits/main" target="_blank" rel="noopener noreferrer">public repository</a>, the commit for this build names its root hash)</span></dd>
          <dt>Files in build</dt><dd>{Object.keys(res.manifest.files).length}</dd>
        </dl>}
        <Checks checks={res.checks} />
        <p class="small">Compare the root hash with the list published at <a href="https://docs.r0.computer/verify-app.html" target="_blank" rel="noopener noreferrer">docs.r0.computer/verify-app.html</a>.</p>
    </> : <p role="status">Hashing files…</p> },
    every: { title: 'Check every file', body: () => <>
        {busy && <p role="status">Hashing files…</p>}
        {res && (!res.all ? <button class="btn" onClick={() => run(true)} disabled={busy}>Check every file in the build (downloads about 57 MB, including the voice model)</button> : <Checks checks={res.checks} />)}
    </> },
    keylog: { title: 'Public key log', body: () => <>
      <p>Every key r0 gives your device (the relay encryption key, the key that signs credits, the receipt keys) and every app build r0 deploys is first written to an append-only public log. Your device checks that the keys it was given are in the log, that the log is signed by r0's receipt key, and that it only grew since this device last looked. If r0 gave you a key it does not show everyone, or rewrote the log, sending stops.</p>
      {!kl && <p role="status">{cfg ? 'Checking the key log…' : 'Loading…'}</p>}
      {kl && <Checks checks={[kl, ...(log?.witness ? [log.witness] : []), ...(log?.devices ? [log.devices] : [])]} />}
      {log?.head && <dl class="kv small">
          <dt>Entries</dt><dd>{log.head.size}</dd>
          <dt>Root</dt><dd class="mono wrap">{log.head.root}</dd>
          <dt>Signed</dt><dd>{log.head.at}</dd>

      </dl>}
      <h3>Witnesses</h3>
      <p>A signed log alone cannot show whether r0 gives everyone the same log. Witnesses close that gap: people outside r0 run <span class="mono">r0 witness</span> on their own computer, which checks that the log only grew and then signs its head. Your device accepts the log only if the witnesses built into this app signed the same log. If a witness signed a log that contradicts yours, sending stops. No independent witness runs yet (soon): until then this check is skipped and says so.</p>
      <h3>Relay keys rotate</h3>
      <p>The key your device uses to reach r0 through the relay is replaced every day. The old key still works for one more hour, then r0 deletes it. Someone who later stole r0's servers could not decrypt relay traffic recorded before that. Each new key enters the log above before it is used.</p>
      {cfg?.gatewayKeys?.length ? <ul class="small">{cfg.gatewayKeys.map((k) => <li key={k.id}>
        Key {k.id} ({k.kem === 'xwing' ? 'X25519 + ML-KEM-768' : 'X25519'}): offered until {k.currentUntil.slice(0, 16).replace('T', ' ')} UTC, deleted after {k.expires.slice(0, 16).replace('T', ' ')} UTC
      </li>)}</ul> : null}
      <p class="small">The same lifetimes also come in the standard binary form for these key lists (an IETF draft for extended OHTTP key configurations). Before each send this device checks the key it is about to use against that list. A key past its lifetime means the configuration is old, so it is reloaded first; if this device's clock is wrong, the reload shows the same thing and the message goes out anyway, because r0's gateway refuses retired keys itself. A key missing from the list stops the send.</p>
      <p class="small">Anyone can run the same check from a computer, and keep the head to compare next time: <span class="mono">r0 keylog --state head.json</span>. Comparing heads with other people (above, or with <span class="mono">r0 keylog --compare CODE</span>), or with the root anchored on Base Sepolia, shows whether everyone sees the same log.</p>
    </> },
    compare: { title: 'Compare with someone else', body: () => <>
      {log?.head ? <>{cfg && log.entries && kl?.status !== 'fail' && <HeadCompare bare cfg={cfg} head={log.head} entries={log.entries} />}</> : <p role="status">{cfg ? 'Checking the key log…' : 'Loading…'}</p>}
    </> },
    entries: { title: 'All entries', body: () => <div class="small">
      {log?.head ? <ul>{(log.entries ?? []).map((e) => <li key={e.kind + e.value}><span class="mono">{e.at.slice(0, 16).replace('T', ' ')}</span> {e.kind}{e.note ? ` (${e.note})` : ''}<br /><span class="mono wrap">{e.value}</span></li>)}</ul> : <p role="status">{cfg ? 'Checking the key log…' : 'Loading…'}</p>}
    </div> },
    checks: { title: 'What this page checks', body: () => <>
      <p>Your device checks the AI provider's enclave before it sends anything. This screen checks the other side: the code of this app. Each build lists the SHA-256 of every file it serves and one root hash over that list. Building the same source commit twice gives the same files, byte for byte (checked on every deploy), and each deploy publishes its root hash in the docs.</p>
      <h3 id="advisories">Hardware advisories r0 checks</h3>
      <p>Hardware enclaves get security fixes. Where a fix shows in the signed hardware report, r0 checks for it before your message is sent, and a machine without it is shown as partly verified with a warning that names the advisory (strict mode then refuses it). This table is built into the app, so this page shows exactly what your device applies. The same table: <span class="mono">r0 advisories</span>.</p>
      <div class="table-wrap"><table class="small advisories">
        <thead><tr><th scope="col">Advisory</th><th scope="col">How r0 checks it</th></tr></thead>
        <tbody>{advisoryTable().map((r) => <tr key={r.id}>
          <td><a href={r.url} target="_blank" rel="noopener noreferrer">{r.vendor} {r.id}</a>{r.name ? <><br />{r.name}{r.cve ? `, ${r.cve}` : ''}</> : null}{r.published ? <><br /><span class="muted">published {r.published}</span></> : null}</td>
          <td><b>{r.how === 'floor' ? "Checked: r0's floor" : r.how === 'vendor-verdict' ? "Checked: the vendor's own verdict" : r.how === 'shown' ? 'Checked: shown in the details' : r.how === 'warn' ? 'Checked: a warning when not fixed' : 'Not checkable'}</b><br />{r.rule}
            {r.floor ? <ul>{r.floor.map((f) => <li key={f.line}>{lineName(f.line)}: <span class="mono">TCB[SNP] {hex(f.snp)}</span> or mitigation bit {f.mitBit}</li>)}</ul> : null}
            {r.ucode ? <ul>{r.ucode.map((f) => <li key={f.line}>{f.line}: <span class="mono">TCB[MICROCODE] {hex(f.min)}</span></li>)}</ul> : null}
            {r.reviewed ? <><br /><span class="muted">Vendor page last read by r0: {r.reviewed}</span></> : null}</td>
        </tr>)}</tbody>
      </table></div>

      <h3 id="engine-advisories">Inference engine advisories</h3>
      <p>The inference engine reads every message in clear inside the enclave, and the hardware report proves which build runs, not that the build is safe. When the attested data states the engine's version, your device compares it with the published advisories below and shows a warning naming them. A version tag is a label the operator chose, so this check is never shown as passed. Today r0's providers name their engines in the attested deploy log without a version, so this check says it cannot rule these out; it does not block. Builds known to be exploited are blocked by digest or deploy commit instead (r0's block list, also in the public key log).</p>
      <details class="small"><summary>Advisories r0 tracks ({ENGINE_ADVISORIES.length}, read {ENGINE_REVIEWED})</summary>
        <ul>{ENGINE_ADVISORIES.map((a) => <li key={a.id}><a href={advisoryUrl(a)} target="_blank" rel="noopener noreferrer">{a.kind} {a.cve ?? a.id}</a>: {a.what}; {a.fixed ? `fixed in ${a.fixed}` : `no fix listed (affected up to ${a.lastAffected} at least)`}</li>)}</ul>
      </details>
      <h3>What protects the code while it runs</h3>
      <ul>
        <li><b>Subresource integrity.</b> The page pins the SHA-384 of its main script and stylesheet, and an import map pins the hash of every script chunk loaded later (PDF reader, voice, provider checks). The browser refuses a chunk that does not match.</li>
        <li><b>Strict content security policy.</b> Scripts only from this origin plus the one hashed import map; no inline scripts, no plugins, no forms. Trusted Types are required, and the only policy allows script URLs from this origin and refuses HTML and script text, so no code can write HTML into the page or run strings as code. Network requests go only to r0 and the Base Sepolia node (Intel's collateral is fetched for you through the relay, so Intel's cache never sees your IP).</li>
      </ul>
      <details class="small"><summary>Content security policy of this page</summary><p class="mono wrap">{csp}</p></details>
      <h3>Limits, honestly</h3>
      <ul>
        <li>The manifest comes from the same server as the app. A server that wanted to cheat could serve a matching fake manifest to you. Comparing the root hash with the published list, from another device or later, makes that visible; it is not proof on its own.</li>
        <li>You can rebuild this app yourself: the source is at <a href="https://github.com/r0computer/r0" target="_blank" rel="noopener noreferrer">github.com/r0computer/r0</a>, and the same source gives the same root hash (<a href="https://docs.r0.computer/verify-app.html#rebuild-it-yourself" target="_blank" rel="noopener noreferrer">steps</a>). That shows this build matches its public source; it does not show that the source has no mistakes.</li>
        <li>The service worker and the PDF reader's worker are covered by the manifest check, not by integrity attributes (browsers have none for them).</li>
      </ul>
    </> },
  };
  return (
    <div class="page">
      <a href="#/" class="back"><Icon name="back" size={14} /><Mark size={16} />r0</a>
      <h1>Verify this app</h1>
      {busy && !res && <p role="status">Hashing files…</p>}
      {res && <>
        <h2 class={`page-big${ok ? '' : ' bad'}`}>{ok ? 'This app matches its build manifest' : 'Something does not match'}</h2>
        <ul class="page-lines" aria-label="What your device checked">{lines.map((c) => <li key={c.id} class={`pl-${c.status}`}>
          <span class={`ck-ic ${c.status === 'pass' ? 'ok' : c.status === 'fail' ? 'bad' : 'note'}`}>{c.status === 'pass' ? <Icon name="check" size={20} label="passed" /> : c.status === 'fail' ? <Icon name="cross" size={20} label="failed" /> : <span class="ck-ring" role="img" aria-label="with a note" />}</span>
          <span>{c.label}</span></li>)}</ul>
      </>}
      <PageRows open={row} setOpen={setOpen} pages={pages} rows={ROWS} />
    </div>
  );
}
