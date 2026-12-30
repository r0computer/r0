import { Mark } from './Brand.tsx';
// Public status: r0's own attestation checks of every model and provider (every 30 minutes, 7 days kept), and a
// button to run the same check in this browser. State is shown by colour AND bar height AND words (never colour alone).
import { useEffect, useState } from 'preact/hooks';
import { Icon } from './icons.tsx';
import { Checks } from './Badge.tsx';
import { hwBadge } from './ModelPicker.tsx';
import * as vault from '../lib/vault.ts';
import { recheckState, recheckDue, type RecheckState } from '../lib/revocation.ts';
import { API, publicGet, cachedConfig, loadConfig, providerName, type Config } from '../lib/api.ts';
import { verifyModel, verifyProvider, type Verified } from '../lib/verify.ts';
import { buckets, summary, pointWord, changeLines, logLines, overview, cardId, type StatusData, type StatusTarget, type Variant } from '../lib/status.ts';
import { advisoryLinks } from '../../../attest/src/intelTcb.ts';
import { localDateTime } from '../lib/localTime.ts';
import { shortName } from '../lib/shortName.ts';
import { Sheet } from './Sheet.tsx';
import { PageRows, usePageRow } from './PageParts.tsx';

const ago = (iso?: string) => {
  if (!iso) return 'not yet';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

function Strip({ t }: { t: StatusTarget }) {
  const b = buckets(t.points, Date.now());
  const s = summary(t.points, Date.now());
  return (
    <div class="strip-wrap">
      <div class="strip" role="img" aria-label={`Last 24 hours: ${s.text24}`}>
        {b.map((x, i) => <span key={i} class={`cell ${x.cls}`} title={x.title} />)}
      </div>
      <div class="strip-axis small muted" aria-hidden="true"><span>24 h ago</span><span>now</span></div>
    </div>
  );
}

function Target({ t, cfg }: { t: StatusTarget; cfg?: Config }) {
  const [open, setOpen] = useState(false);
  const [mine, setMine] = useState<Verified | 'busy'>();
  const last = t.points.at(-1);
  const s = summary(t.points, Date.now());
  const changes = changeLines(t.changes);
  const logs = logLines(t.logEvents);
  const offered = t.kind === 'provider' || !!cfg?.models.some((m) => m.id === t.id);
  const check = async () => {
    if (!cfg) return;
    setMine('busy');
    setMine(t.kind === 'provider' ? await verifyProvider(cfg, t.provider) : await verifyModel(cfg, t.id, true));
  };
  const v = mine && mine !== 'busy' ? mine : undefined;
  const hb = v ? hwBadge(v) : undefined;
  return (
    <li class="scard" id={cardId(t.id)} tabIndex={-1}>
      <div class="prow">
        <div><b>{t.name}</b> <span class="small muted">{t.kind === 'provider' ? (t.provider === 'chutes' ? 'one model instance' : 'router attestation') + (cfg && !cfg.models.some((m) => m.provider === t.provider) ? ' (answers soon)' : '') : `via ${providerName(cfg, t.provider)}`}</span></div>
        <span class={`spill ${last ? pointWord(last).cls : 'none'}`}><Icon name={last ? pointWord(last).icon : 'dash'} size={12} />{last ? pointWord(last).word : 'No data'}</span>
      </div>
      <Strip t={t} />
      <p class="small">{s.text24}. Last 7 days: {s.text7}.{last?.why ? ` Last issue: ${last.why}.` : ''}{!offered ? ' No longer offered.' : ''}</p>
      {t.seen?.intel && <IntelLine fact={t.seen.intel} />}
      {changes.length > 0 ? (
        <details class="small changes">
          <summary>{changes.length === 1 ? '1 change' : `${changes.length} changes`} in software or Intel's verdict in the last 7 days</summary>
          <ul>{changes.map((c) => <li key={c.t + c.what}><span class="muted">{localDateTime(c.t)}</span> {c.text}</li>)}</ul>
        </details>
      ) : <p class="small muted">No change in software or Intel's verdict seen in the last 7 days.</p>}
      {(t.variants?.length ?? 0) > 1 && <Variants vs={t.variants!} />}
      {logs.length > 0 ? (
        <details class="small changes">
          <summary>{logs.length === 1 ? '1 deploy log event' : `${logs.length} deploy log events`} in the last 7 days</summary>
          <p class="muted">What the provider starts after boot is not in the boot measurement. It is in a deploy log that the enclave signs in its quote; r0 follows that log for each enclave instance. Entries are shown as the provider wrote them; r0 does not review them.</p>
          <ul>{logs.map((c, i) => <li key={i}><span class="muted">{localDateTime(c.t)}</span> {c.text}{c.detail.length > 0 && <ul class="mono">{c.detail.map((d, i) => <li key={i}>{d}</li>)}</ul>}</li>)}</ul>
        </details>
      ) : t.instances ? <p class="small muted">No new deploy log entry on the {t.instances === 1 ? 'enclave instance' : `${t.instances} enclave instances`} r0 compared in the last 7 days.</p> : null}
      {!!t.uncompared && <p class="small muted">{t.uncompared === 1 ? 'The deploy log of 1 enclave instance was' : `The deploy logs of ${t.uncompared} enclave instances were`} too long to compare (more than 20,000 entries).</p>}
      <div class="prow">
        <button class="link small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide table' : 'Show as table'}</button>
        {t.ear && <a class="small ear" href={`${API}/status/ear?target=${encodeURIComponent(t.id)}`} download={`r0-ear-${t.id.replace(/[^a-z0-9-]/gi, '-')}.jwt`}>Signed result (EAR)</a>}
        {offered && <button class="btn small" disabled={mine === 'busy'} onClick={check}>{mine === 'busy' ? 'Checking…' : v ? 'Check again on this device' : 'Check now on this device'}</button>}
        {hb && <span class={`hw ${hb.cls}`} role="status">{hb.text}</span>}
      </div>
      {v && <><p class="small">{v.summary}</p><Checks checks={v.checks} /></>}
      {open && (
        <table class="stable small">
          <caption class="sr-only">Checks of {t.name}, newest first</caption>
          <thead><tr><th scope="col">Time (your clock)</th><th scope="col">Result</th><th scope="col">Measurement</th><th scope="col">Note</th></tr></thead>
          <tbody>{[...t.points].reverse().slice(0, 48).map((p) => (
            <tr key={p.t}><td>{localDateTime(p.t)}</td><td>{pointWord(p).word}</td><td class="mono">{p.m ?? ''}</td><td>{p.why ?? ''}</td></tr>
          ))}</tbody>
        </table>
      )}
    </li>
  );
}

/** U-variants: a model served by several enclaves with different measured software, each one with when r0 saw it. */
function Variants({ vs }: { vs: Variant[] }) {
  const when = (t: string) => localDateTime(t);
  return (
    <details class="small changes variants">
      <summary>Runs on {vs.length} enclave variants (last 7 days)</summary>
      <p class="muted">The provider serves this model from more than one enclave, each with its own measured software. Every one passed r0's check when it answered; an answer can come from any of them. Switching between them is not listed as a change.</p>
      <ul>{vs.map((v) => <li key={v.m}><span class="mono">{v.m}…</span> <span class="muted">first seen {when(v.first)}, last seen {when(v.last)}</span>
        {(v.gpu || v.tdx || v.snp) && <ul class="mono">{v.gpu && <li>GPU: {v.gpu}</li>}{v.tdx && <li>TDX module: {v.tdx}</li>}{v.snp && <li>SEV-SNP: {v.snp}</li>}</ul>}</li>)}</ul>
    </details>
  );
}

export function StatusPage() {
  const [data, setData] = useState<StatusData>();
  const [err, setErr] = useState('');
  const [cfg, setCfg] = useState<Config | undefined>(cachedConfig());
  useEffect(() => {
    // Right after a gateway restart the first round may not have run yet: ask again every 15 s until it has.
    let stop = false, timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => publicGet('/status', { cache: 'no-store' }).then((r) => r.ok ? r.json() : Promise.reject(new Error(`status ${r.status}`)))
      .then((d: StatusData) => { if (stop) return; setData(d); setErr(''); if (!d.targets?.some((t) => t.points?.length)) timer = setTimeout(load, 15_000); })
      .catch((e) => { if (!stop) setErr(e.message); });
    load();
    loadConfig().then(setCfg).catch(() => {});
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, []);
  const models = data?.targets.filter((t) => t.kind === 'model') ?? [];
  // NIGHT-4c: a provider is checked here only while it answers no messages; once its models are listed the old card
  // (no check in the last day) would still say "not answering yet" for up to 7 days.
  const providers = data?.targets.filter((t) => t.kind === 'provider' && t.points.some((p) => Date.now() - Date.parse(p.t) < 24 * 3600_000)) ?? [];
  // APP-rest point 4 (owner, 30 December): the result first (how many machines answered in the last round, and when),
  // then one line per model (short name, provider, the last 7 days, its word); a tap opens today's card. Today's
  // paragraphs, the legend and the overview are behind "How this page works".
  const [open, setOpen] = usePageRow('status', ['how', 'earlier']);
  const [card, setCard0] = useState<string>();
  // A link can name one card (#/status/st-<id>; the status feed's entries do): it opens once the data is there.
  const cardInHash = () => /^#\/status\/(st-[A-Za-z0-9_-]+)/.exec(location.hash)?.[1];
  useEffect(() => {
    // as usePageRow: once open, the address goes back to #/status, so closing (or Back on a touch screen) can't reopen it
    const f = () => { const c = cardInHash(), t = c && data?.targets.find((x) => cardId(x.id) === c); if (t) { setCard0(t.id); history.replaceState(history.state, '', '#/status'); } };
    f(); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f);
  }, [data]);
  const setCard = setCard0;
  const all = [...models, ...providers];
  const names = models.map((t) => t.name);
  // lastRun is written after the round's points: a load in between has points but no lastRun, so take the newest point
  const lastRun = data?.lastRun || all.map((t) => t.points.at(-1)?.t ?? '').sort().at(-1) || undefined;
  const round = lastRun ? all.filter((t) => t.points.at(-1)?.t === lastRun) : [];
  const answered = round.filter((t) => t.points.at(-1)!.state !== 'unreachable').length;
  // the line under the big one counts the same round (owner, 30 December: 33 of 33 answered over 5 + 29 + 1 = 35)
  const groups = overview(round);
  const cardT = card ? all.find((t) => t.id === card) : undefined;
  const nameOf = (t: StatusTarget) => (t.kind === 'provider' ? t.name : shortName(t.name, names));
  const line = (t: StatusTarget) => {
    const last = t.points.at(-1), w = last ? pointWord(last) : undefined;
    return <li key={t.id}><button class="sline" onClick={() => setCard(t.id)} aria-label={`${nameOf(t)}, ${providerName(cfg, t.provider)}: ${w?.word ?? 'No data'}. Open its card`}>
      <span class="sl-name"><b>{nameOf(t)}</b><span class="muted">{t.kind === 'provider' ? 'Provider check' : providerName(cfg, t.provider)}</span></span>
      <Week t={t} />
      <span class={`sl-word ${w?.cls ?? 'none'}`}>{w?.word ?? 'No data'}</span>
    </button></li>;
  };
  return (
    <div class="page status-page">
      <a href="#/" class="back"><Icon name="back" size={14} /><Mark size={16} />r0</a>
      <h1>Status</h1>
      {err && <p class="error" role="alert">Could not load the status: {err}</p>}
      {!data && !err && <p role="status">Loading…</p>}
      {data && <>
        <p class="page-big">{round.length ? `${answered} of ${round.length} machines answered in the last round, ${ago(lastRun)}.` : 'No round has run yet.'}</p>
        {groups.length > 0 && <p class="page-sub">{groups.map((g) => `${g.items.length} ${g.word.toLowerCase()}`).join(', ')}.{data.mode === 'demo' ? ' Demo mode: simulated enclaves.' : ''}</p>}
        {models.length ? <ul class="slines" aria-label="Models">{models.map(line)}</ul> : <p class="small">No checks yet.</p>}
        {providers.length > 0 && <><h2>Providers not answering yet</h2><ul class="slines">{providers.map(line)}</ul></>}
      </>}
      <PageRows open={open} setOpen={setOpen} pages={{
        how: { title: 'How this page works', body: () => <>
      <p>Every 30 minutes r0 asks each enclave for a fresh attestation and checks it with the same code your device runs before every chat. This page shows those results for the last 7 days. They are r0's own observations: use <b>Check now on this device</b> to run the check yourself. Each card also lists when the provider's measured software changed (enclave measurement, container configuration, deployed code, inference engine, GPU driver and VBIOS, TDX module, AMD SEV-SNP firmware) and when Intel's verdict on the platform, or r0's verdict on an AMD platform, changed, so you can see when the code you trust was replaced, not only that it verifies.</p>
      <p class="small">Each card's latest result is also available signed, in the standard IETF attestation result format (EAR, a JWT signed with EdDSA), for other tools to read. The signing key is in r0's public key log; <span class="mono">r0 ear</span> checks them all from a computer.</p>
      <p class="small">Follow changes without visiting: <a href={`${API}/status/feed.xml`} type="application/atom+xml">status feed (Atom)</a>, with every change of a result and of the measured software. A model served by several enclaves answers from either one: moving between software seen in the last day is not listed again.</p>
          {data && <>
        <p class="small muted">Last round: {ago(data.lastRun)}. {data.mode === 'demo' ? 'Demo mode: no real provider is connected, so results are for simulated enclaves.' : ''}</p>
        <ul class="legend small" aria-label="Legend">
          <li><span class="cell ok" aria-hidden="true" />Verified, or Verified, with notes (full bar)</li>
          <li><span class="cell warn" aria-hidden="true" />Partly verified or demo (shorter bar)</li>
          <li><span class="cell bad" aria-hidden="true" />Failed or unreachable (shortest bar)</li>
          <li><span class="cell none" aria-hidden="true" />No check</li>
        </ul>
            {models.length > 0 && <Glance models={models} cfg={cfg} onOpen={(id) => { setOpen(''); setCard(id); }} />}
          </>}
        </> },
        earlier: { title: 'Your earlier answers', body: () => (cfg ? <PastChecks bare cfg={cfg} /> : <p role="status">Loading…</p>) },
      }} rows={[{ id: 'how', name: 'How this page works' }, ...(cfg && vault.isUnlocked() ? [{ id: 'earlier', name: 'Your earlier answers' }] : [])]} />
      {cardT && <Sheet title={nameOf(cardT)} onClose={() => setCard(undefined)}><ul class="plist page-sheet"><Target t={cardT} cfg={cfg} /></ul></Sheet>}
    </div>
  );
}

/** The last 7 days of a model in one small bar (worst result of each 4 hours), as the card's strip shows the last day. */
function Week({ t }: { t: StatusTarget }) {
  const b = buckets(t.points, Date.now(), 42, 4 * 3600_000);
  return <span class="strip week" aria-hidden="true">{b.map((x, i) => <span key={i} class={`cell ${x.cls}`} />)}</span>;
}

/** Every model's latest result in a few lines; a tap on a name scrolls to its card and moves focus there. */
function Glance({ models, cfg, onOpen }: { models: StatusTarget[]; cfg?: Config; /** APP-rest: the cards are in sheets now */ onOpen?: (id: string) => void }) {
  const groups = overview(models);
  // The same model at several providers: name the provider so each link is unambiguous.
  const twice = new Set(models.map((m) => m.name).filter((n, i, a) => a.indexOf(n) !== i));
  const via = new Map(models.map((m) => [m.id, providerName(cfg, m.provider)]));
  const jump = (id: string) => {
    if (onOpen) { onOpen(id); return; }
    const el = document.getElementById(cardId(id));
    if (!el) return;
    el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    el.focus({ preventScroll: true });
  };
  return (
    <section class="glance" aria-labelledby="gl-h">
      <h2 id="gl-h">At a glance</h2>
      <p class="small">Latest check of {models.length === 1 ? 'the 1 model' : `all ${models.length} models`}: {groups.map((g) => `${g.items.length} ${g.word.toLowerCase()}`).join(', ')}. Select a name to go to its card.</p>
      {groups.map((g) => (
        <div key={g.word} class="glance-group">
          <span class={`spill ${g.cls}`}><Icon name={g.icon} size={12} />{g.word} ({g.items.length})</span>
          <ul class="glance-list small">{g.items.map((m) => <li key={m.id}><button class="link" onClick={() => jump(m.id)}>{m.name}{twice.has(m.name) && <span class="muted"> via {via.get(m.id)}</span>}</button></li>)}</ul>
        </div>
      ))}
    </section>
  );
}

/** Revocation watch over the evidence kept on this device (lib/revocation.ts). Only shown when the vault is open. */
function PastChecks({ cfg, bare }: { cfg: Config; /** in its own sheet, which has the title */ bare?: boolean }) {
  const [st, setSt] = useState<RecheckState>();
  const [kept, setKept] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!vault.isUnlocked()) return;
    recheckState().then(setSt).catch(() => {});
    vault.get<unknown[]>('evidence-index').then((x) => setKept(x?.length ?? 0)).catch(() => {});
  }, []);
  if (!vault.isUnlocked()) return null;
  const list = Object.entries(st?.results ?? {});
  const n = (k: string) => list.filter(([, r]) => r.state === k).length;
  const revoked = list.filter(([, r]) => r.state === 'revoked');
  return (
    <section class="pastchecks" aria-labelledby={bare ? undefined : 'pc-h'}>
      {!bare && <h2 id="pc-h">Your earlier answers</h2>}
      <p class="small">This device keeps the attestation evidence of {kept === 1 ? 'its latest check' : kept ? `its newest ${kept} checks` : 'its newest checks'}. Once a day it judges {kept === 1 ? 'it' : 'them'} again as of today, with fresh Intel data and r0's current list of blocked inference builds. If an enclave that answered you was later revoked, its answers are flagged here and in their checks.</p>
      {st?.checkedAt
        ? <p class="small" role="status">Last re-check {localDateTime(st.checkedAt)}: {n('ok')} still pass, {n('revoked')} no longer pass, {n('unchecked')} not checked.</p>
        : <p class="small muted">{kept ? 'Not re-checked yet.' : 'No evidence kept yet: it is kept from your next answer on.'}</p>}
      {revoked.length > 0 && <ul class="checks">{revoked.map(([nonce, r]) => <li key={nonce} class="fail"><span class="ic"><Icon name="cross" size={12} label="failed" /></span><div><div>Check {nonce.slice(0, 8)}… no longer passes</div><div class="mono small muted">{r.reason}</div></div></li>)}</ul>}
      {kept > 0 && <button class="btn small" disabled={busy} onClick={async () => { setBusy(true); try { setSt(await recheckDue(cfg, true)); } finally { setBusy(false); } }}>{busy ? 'Checking…' : 'Re-check now'}</button>}
    </section>
  );
}

/** Intel's latest verdict for this target, with links to the advisories that apply. */
function IntelLine({ fact }: { fact: string }) {
  const m = /^(\w+)(?:, evaluation (\d+))?, advisories (.*)$/.exec(fact);
  if (!m) return null;
  const links = advisoryLinks(m[3] === 'none' ? [] : m[3].split(' '));
  return (
    <p class="small intel-line">Intel's verdict at r0's last successful check: TCB {m[1]}{m[2] ? `, TCB evaluation ${m[2]}` : ''}. {links.length
      ? <>Advisories that apply: {links.map((l, i) => <>{i > 0 && ', '}<a key={l.href} href={l.href} target="_blank" rel="noopener noreferrer">{l.text}</a></>)}.</>
      : 'No Intel advisory applies.'}</p>
  );
}
