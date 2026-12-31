import { NET, NETS, Reader, familyOf, load, save, type Batch, type Enclave } from './chain.ts';
import { DAY, spanFor, spanName } from './roots.ts';
import { Timeline } from './timeline.ts';
import { ago, utc, short } from './format.ts';
import { h, out } from './dom.ts';
import { mountCheck } from './check.ts';

const $ = (id: string) => document.getElementById(id)!;
const n = (x: number) => x.toLocaleString('en-US');
const receipts = (x: number) => `${n(x)} ${x === 1 ? 'receipt' : 'receipts'}`;
const REFRESH = 60_000;

const { anchor: ANCHOR, registry: REGISTRY, deployBlock: DEPLOY_BLOCK, explorer: EXPLORER, sources: SOURCES } = NET;
const reader = new Reader(NET);
// MAIN1: which chain this page shows, and the way to the other one.
const other = NET.key === 'base' ? NETS.sepolia : NETS.base;
$('net-name').textContent = NET.test ? `${NET.name}, a public test network` : NET.name;
$('net-switch').replaceChildren(...(NET.key === 'base'
  ? [`Receipts are stored on Base since ${NET.since}. Earlier batches stay on Base Sepolia, a test network: `, h('a', { href: '/?net=sepolia' }, 'see the Base Sepolia history'), '.']
  : [`This is the history on Base Sepolia, a test network, from ${NET.since} to ${other.since}. New batches are stored on Base: `, h('a', { href: '/' }, 'see Base'), '.']));
$('net-about').textContent = NET.test ? 'Base Sepolia is a test network: its coins have no value, and it can be reset by its operators. r0 stopped writing to it on 2026-12-21.'
  : 'Base is a public network. Only r0\'s hot wallet may add batches and enclave records; it cannot change the contracts or their roles. The owner of both contracts is a separate wallet.';
const batches = new Map<number, Batch>();
// U-count: own test requests per batch, as r0 says in its batch list (not on the chain; absent before 2026-12-24).
const ownByTx = new Map<string, number>();
/** X402-notary: notary entries per batch transaction, as r0's list says (hashes of others' work, never receipts) */
const notaryByTx = new Map<string, number>();
/** PHALA-shield: Shielded records per batch transaction (signed by the forwarder enclave; not receipts) */
const shieldedByTx = new Map<string, number>();
/** MAIL-batch: r0 mail entries per batch transaction (book heads and proof marks; not receipts) */
const mailByTx = new Map<string, number>();
let ownAt = -Infinity;
async function readOwn() {
  if (performance.now() - ownAt < 10 * 60_000) return;
  ownAt = performance.now();
  try {
    const f = await fetch(NET.batchesFile, { credentials: 'omit', cache: 'no-cache', signal: AbortSignal.timeout(20_000) });
    if (!f.ok) return;
    const j = await f.json();
    for (const b of Array.isArray(j?.batches) ? j.batches : []) {
      if (typeof b?.tx === 'string' && Number.isInteger(b.own) && b.own >= 0) ownByTx.set(b.tx.toLowerCase(), b.own);
      if (typeof b?.tx === 'string' && Number.isInteger(b.notary) && b.notary > 0) notaryByTx.set(b.tx.toLowerCase(), b.notary);
      if (typeof b?.tx === 'string' && Number.isInteger(b.shielded) && b.shielded > 0) shieldedByTx.set(b.tx.toLowerCase(), b.shielded);
      if (typeof b?.tx === 'string' && Number.isInteger(b.mail) && b.mail > 0) mailByTx.set(b.tx.toLowerCase(), b.mail);
    }
    paint();
  } catch { ownAt = -Infinity; /* tried again on the next refresh */ }
}
/** Own tests in a batch, or undefined when the batch was not split (older, or a count that does not fit). */
const ownOf = (b: Batch) => { const k = ownByTx.get(b.tx.toLowerCase()); return k !== undefined && k <= b.receipts ? k : undefined; };
/** X402-notary: notary entries in a batch (0 when none or not listed). The chain's count holds receipts only. */
const notaryOf = (b: { tx: string }) => notaryByTx.get(b.tx.toLowerCase()) ?? 0;
/** A batch with no receipts is a key log head, unless r0's list says it holds notary entries. */
const shieldedOf = (b: { tx: string }) => shieldedByTx.get(b.tx.toLowerCase()) ?? 0;
const mailOf = (b: { tx: string }) => mailByTx.get(b.tx.toLowerCase()) ?? 0;
const keyLogOf = (b: Batch) => b.keyLog && !notaryOf(b) && !shieldedOf(b) && !mailOf(b);
const tests = (x: number) => `${n(x)} own ${x === 1 ? 'test' : 'tests'}`;
const records = new Map<number, string>();
let enclaves: Enclave[] = [];
let head: { block: number; time: number; batches: number; enclaves: number } | undefined;
let headSeen = 0;            // performance.now() when `head` was read
let from = 0;                // lowest block read so far, without a gap up to `readTo`
let readTo = 0;
let picked = -1, followNewest = true, drawn = false, failed = '';

// The chain's clock, carried on by this device: a wrong device clock does not move the batches.
const now = () => (head ? head.time + (performance.now() - headSeen) / 1000 : 0);
const known = () => [...batches.values()].filter((b) => b.time > 0).sort((a, b) => b.batch - a.batch);
const real = () => known().filter((b) => !b.keyLog);
const complete = () => !!head && from <= DEPLOY_BLOCK && known().length >= head.batches;

const timeline = new Timeline($('roots'), (id) => { picked = id; followNewest = false; details(); }, (on) => { $('replay').textContent = on ? 'Stop' : `Replay ${spanName(shown).replace(' hours', ' h')}`; $('replay').dataset.on = on ? '1' : ''; });
let shown = DAY;             // the span the line shows (X1-empty: wider when the last 24 h has no receipt batch)
$('replay').addEventListener('click', () => ($('replay').dataset.on ? (timeline.stop(), paint()) : timeline.replay()));

$('older').addEventListener('click', () => timeline.move(-1));
$('newer').addEventListener('click', () => timeline.move(1));

function details() {
  const b = batches.get(picked), box = $('picked');
  ($('older') as HTMLButtonElement).disabled = !timeline.can(-1); ($('newer') as HTMLButtonElement).disabled = !timeline.can(1);
  if (!b) { box.replaceChildren(h('p', { class: 'sub' }, head ? 'No batch to show yet.' : 'Reading the chain…')); return; }
  const key = `${b.batch}:${ownOf(b) ?? ''}:${notaryOf(b)}:${shieldedOf(b)}:${mailOf(b)}`;
  if (box.dataset.key === key) { const t = box.querySelector('[data-ago]'); if (t) t.textContent = ago(now() - b.time); return; } // no repeat for screen readers
  box.dataset.key = key;
  box.replaceChildren(h('h3', {}, `Batch ${b.batch}`), h('dl', { class: 'kv' },
    h('dt', {}, 'Receipts'), h('dd', {}, n(b.receipts)),
    h('dt', {}, 'Own tests'), h('dd', {}, ownOf(b) !== undefined ? `${n(ownOf(b)!)}, other requests ${n(b.receipts - ownOf(b)!)}` : 'not counted apart (batches before 24 December 2026)'),
    ...(notaryOf(b) ? [h('dt', {}, 'Notary entries'), h('dd', {}, `${n(notaryOf(b))} (hashes of other people's work, timestamped; not receipts and not counted as receipts)`)] : []),
    ...(shieldedOf(b) ? [h('dt', {}, 'Shielded records'), h('dd', {}, `${n(shieldedOf(b))} (signed by r0's forwarder enclave: this text went to the provider and this answer came back; not receipts and not counted as receipts)`)] : []),
    ...(mailOf(b) ? [h('dt', {}, 'r0 mail entries'), h('dd', {}, `${n(mailOf(b))} (heads of the r0 mail name book and marks of mails that can be proven later; not receipts and not counted as receipts)`)] : []),
    h('dt', {}, 'Root hash'), h('dd', { class: 'mono' }, b.root),
    h('dt', {}, 'Block'), h('dd', {}, n(b.block)),
    h('dt', {}, 'Time'), h('dd', {}, utc(b.time), ' (', h('span', { 'data-ago': '', 'aria-hidden': 'true' }, ago(now() - b.time)), ')'),
    h('dt', {}, 'Transaction'), h('dd', {}, out(`${EXPLORER}/tx/${b.tx}`, 'Open on Basescan'))));
}

function setRows(id: string, rows: HTMLElement[], empty: string) {
  const box = $(id), sig = rows.map((r) => r.outerHTML).join('');
  if (box.dataset.sig === sig && rows.length) return; // do not replace a row someone is reading or has focused
  box.dataset.sig = sig;
  box.replaceChildren(...(rows.length ? rows : [h('p', { class: 'empty' }, empty)]));
}

// ANCHOR-1min (9): with a batch a minute the list goes by UTC day, newest first. Only an open day draws its rows (the
// newest is open), PAGE at a time; the others show one line each, so the page stays quick on a phone.
const PAGE = 50;
const dayOf = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10);
const dayName = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayBoxes = new Map<string, { el: HTMLDetailsElement; sum: HTMLElement; rows: HTMLElement; shown: number; sig: string }>();
let firstDay = true;
const rowOf = (b: Batch) => h('div', { class: 'row' },
  h('div', {}, h('b', {}, `Batch ${b.batch}`), h('div', { class: 'sub' }, receipts(b.receipts) + (ownOf(b) !== undefined ? `, ${tests(ownOf(b)!)}` : '') + (notaryOf(b) ? `, ${n(notaryOf(b))} notary ${notaryOf(b) === 1 ? 'entry' : 'entries'}` : '') + (shieldedOf(b) ? `, ${n(shieldedOf(b))} Shielded ${shieldedOf(b) === 1 ? 'record' : 'records'}` : '') + (mailOf(b) ? `, ${n(mailOf(b))} r0 mail ${mailOf(b) === 1 ? 'entry' : 'entries'}` : ''))),
  h('div', {}, h('div', { class: 'mono' }, short(b.root)), h('div', { class: 'sub' }, `Block ${n(b.block)}, ${utc(b.time)}`)),
  h('div', { class: 'links' }, out(`${EXPLORER}/tx/${b.tx}`, 'Basescan')));
function drawDay(d: string, list: Batch[]) {
  const x = dayBoxes.get(d)!;
  const sum = `${dayName(d)}: ${n(list.length)} ${list.length === 1 ? 'batch' : 'batches'}, ${receipts(list.reduce((a, b) => a + b.receipts, 0))}`;
  if (x.sum.textContent !== sum) x.sum.textContent = sum;
  if (!x.el.open) return;
  const part = list.slice(0, x.shown);
  const sig = `${part.map((b) => `${b.batch}:${b.time}:${ownOf(b) ?? ''}:${notaryOf(b)}:${shieldedOf(b)}:${mailOf(b)}`).join(',')}|${list.length}`;
  if (sig === x.sig) return; // do not replace rows someone is reading or has focused
  x.sig = sig;
  const more = list.length - part.length;
  const btn = more > 0 ? h('button', { type: 'button', class: 'more' }, `Show ${n(Math.min(more, PAGE * 4))} more of ${n(more)}`) : undefined;
  btn?.addEventListener('click', () => {
    const from = x.shown;
    x.shown += PAGE * 4; drawDay(d, days2.get(d) ?? list);
    (x.rows.children[from]?.querySelector('a') as HTMLElement | null)?.focus(); // keyboard: on to the first new row
  });
  x.rows.replaceChildren(...part.map(rowOf), ...(btn ? [btn] : []));
}
function paintDays(list: Batch[], empty: string) {
  const box = $('batches');
  if (!list.length) { if (!box.querySelector('p.empty') || box.textContent !== empty) box.replaceChildren(h('p', { class: 'empty' }, empty)); return; }
  const days = new Map<string, Batch[]>();
  for (const b of list) { const d = dayOf(b.time); days.set(d, [...(days.get(d) ?? []), b]); }
  const order = [...days.keys()].sort().reverse();
  for (const d of order) if (!dayBoxes.has(d)) {
    const sum = h('summary', {}), rows = h('div', { class: 'rows' });
    const el = h('details', { class: 'day' }, sum, rows) as HTMLDetailsElement;
    if (firstDay) { el.open = true; firstDay = false; }
    const x = { el, sum, rows, shown: PAGE, sig: '' };
    dayBoxes.set(d, x);
    el.addEventListener('toggle', () => { if (el.open) drawDay(d, days2.get(d) ?? []); });
  }
  days2 = days;
  for (const d of order) drawDay(d, days.get(d)!);
  const want = order.map((d) => dayBoxes.get(d)!.el);
  if (box.children.length !== want.length || want.some((el, i) => box.children[i] !== el)) box.replaceChildren(...want);
}
let days2 = new Map<string, Batch[]>();

function paint() {
  const list = real(), newest = list[0], t = now();
  if (followNewest && newest) picked = newest.batch;
  if (head) {
    const span = spanFor(newest ? t - newest.time : undefined);
    if (span !== shown) { shown = span; if (!$('replay').dataset.on) $('replay').textContent = `Replay ${spanName(span).replace(' hours', ' h')}`; }
    $('h-roots').textContent = `The last ${spanName(span)}`;
    const note = $('span-note');
    note.hidden = span === DAY || !(newest || complete());
    note.textContent = span === DAY ? '' : newest && t - newest.time <= span ? `No receipt batch in the last 24 hours, so the line shows the last ${spanName(span)}. A batch is stored only when r0 issued receipts.` : `No receipt batch in the last ${spanName(span)}. A batch is stored only when r0 issued receipts.`;
    const items = known().filter((b) => t - b.time <= span).map((b) => ({ id: b.batch, age: t - b.time, receipts: b.receipts, root: b.root, keyLog: keyLogOf(b) }));
    if (items.length || complete()) { timeline.update(items, newest?.batch ?? -1, picked, !drawn, span); drawn = true; }
    ($('replay') as HTMLButtonElement).disabled = !items.some((i) => !i.keyLog);
    $('s-enclaves').textContent = n(head.enclaves);
    const all = complete();
    $('s-batches').textContent = all ? n(list.length) : '…';
    $('s-receipts').textContent = all ? n(list.reduce((a, b) => a + b.receipts, 0)) : '…';
    $('s-notary').textContent = all ? n(known().reduce((a, b) => a + notaryOf(b), 0)) : '…';
    $('s-last').textContent = newest ? ago(t - newest.time) : all ? 'none yet' : '…';
    const split = list.filter((b) => ownOf(b) !== undefined), own = split.reduce((a, b) => a + ownOf(b)!, 0), counted = split.reduce((a, b) => a + b.receipts, 0);
    $('s-split').textContent = !all || !split.length ? (NET.test ? 'These totals include r0\'s own test requests; these older batches were not split.' : 'These totals include r0\'s own test requests. From 24 December 2026 each new batch counts them apart; older batches keep one total.')
      : `These totals include r0's own test requests. Batches since 24 December 2026: ${tests(own)} and ${n(counted - own)} other ${counted - own === 1 ? 'request' : 'requests'}${split.length < list.length ? '; older batches keep one total' : ''}.`;
  }
  details();
  paintDays(list, head && complete() ? 'No batch yet.' : 'Reading the chain…');
  setRows('enclaves', [...enclaves].reverse().map((e) => h('div', { class: 'row' },
    h('div', {}, h('b', {}, familyOf(e.model)), h('div', { class: 'sub' }, e.model)),
    h('div', {}, h('div', { class: 'mono' }, short(e.measurement)), h('div', { class: 'sub' }, `Intel TDX, ${e.method === 2 ? 'report checked by a contract' : 'report checked by r0'}, recorded ${utc(e.time)}`)),
    h('div', { class: 'links' }, out(records.has(e.id) ? `${EXPLORER}/tx/${records.get(e.id)}` : `${EXPLORER}/address/${REGISTRY}#events`, 'Basescan')))), head && !head.enclaves ? 'No enclave on record yet.' : 'Reading the chain…');
  const st = $('status');
  st.classList.toggle('bad', !!failed);
  st.textContent = failed ? (head ? `The last refresh failed (${failed}). The numbers above are from ${ago(t - head.time)}. Trying again every minute.` : `No public node answered (${failed}). Trying again every minute.`)
    : !head ? `Reading ${NET.name}…`
    : complete() ? `Complete: all ${n(head.batches)} entries of the contract read up to block ${n(head.block)} (${n(known().filter(keyLogOf).length)} of them key log heads${known().some((b) => b.keyLog && notaryOf(b)) ? `, ${n(known().filter((b) => b.keyLog && notaryOf(b)).length)} with notary entries only` : ''}${known().some((b) => b.keyLog && !notaryOf(b) && shieldedOf(b)) ? `, ${n(known().filter((b) => b.keyLog && !notaryOf(b) && shieldedOf(b)).length)} with Shielded records only` : ''}${known().some((b) => b.keyLog && !notaryOf(b) && !shieldedOf(b) && mailOf(b)) ? `, ${n(known().filter((b) => b.keyLog && !notaryOf(b) && !shieldedOf(b) && mailOf(b)).length)} with r0 mail entries only` : ''}). Refreshed every minute.`
    : from <= DEPLOY_BLOCK ? `Found ${n(known().length)} of the ${n(head.batches)} entries the contract counts. The totals stay empty until all are read.`
    : `Reading older blocks: ${n(known().length)} of ${n(head.batches)} entries so far.`;
  $('live').className = 'live ' + (failed ? 'off' : head ? 'on' : '');
  $('live-text').textContent = failed ? 'No connection' : head ? 'Live' : 'Connecting';
  if (reader.used.logs) $('nodes').textContent = reader.used.logs === reader.used.state ? `${reader.used.logs} for this visit` : `${reader.used.logs} for the events and ${reader.used.state} for the contract's storage`;
}

/** Times come from the contract's storage, not from the events: that also shows that the root is really stored. */
let confirming: Promise<void> = Promise.resolve();
async function confirmOpen() {
  const open = [...batches.values()].filter((b) => !b.time);
  if (!open.length) return;
  const at = await reader.anchoredAt(open.map((b) => b.root));
  open.forEach((b, i) => { b.time = at[i]; });
}
/** One at a time: a call made while another runs asks only for the roots that are still open after it. */
function confirm(): Promise<void> {
  const next = confirming.then(confirmOpen, confirmOpen);
  confirming = next.catch(() => {});
  return next;
}

async function read(lo: number, hi: number, down: boolean) {
  await reader.events(lo, hi, (p) => {
    p.batches.forEach((b) => { if (!batches.has(b.batch)) batches.set(b.batch, b); });
    p.records.forEach((r) => records.set(r.id, r.tx));
    if (down) from = p.from;
    if (p.batches.length) confirm().then(paint, () => {}); // shown as soon as each part is there
  });
}

let busy = false;
async function refresh() {
  if (busy) return;
  busy = true;
  try {
    const hd = await reader.head();
    if (head && hd.block < head.block) return; // a node that is behind: keep what we have
    if (!readTo) {
      const old = (() => { try { return load(localStorage, NET); } catch { return undefined; } })();
      if (old && old.upTo < hd.block) { old.batches.forEach((b) => batches.set(b.batch, b)); old.records.forEach((r) => records.set(r.id, r.tx)); from = DEPLOY_BLOCK; readTo = old.upTo; }
      else { readTo = hd.block; from = hd.block + 1; }
    }
    head = hd; headSeen = performance.now(); failed = '';
    readOwn();
    paint();
    if (enclaves.length < hd.enclaves) reader.enclaves(hd.enclaves).then((e) => { enclaves = e; paint(); }, () => {});
    // The nodes may be some blocks apart, so the newest stretch is read once more.
    if (readTo < hd.block) { await read(Math.max(DEPLOY_BLOCK, readTo - 100), hd.block, false); readTo = hd.block; }
    if (from > DEPLOY_BLOCK) await read(DEPLOY_BLOCK, from - 1, true);
    await confirm();
    try { if (complete()) save(localStorage, hd.block, [...batches.values()], [...records].map(([id, tx]) => ({ id, tx })), NET); } catch { /* storage switched off */ }
  } catch (e: any) { failed = String(e?.name === 'TimeoutError' ? 'timeout' : e?.message ?? e).slice(0, 90); }
  finally { busy = false; paint(); }
}

$('contracts').replaceChildren(...([['Receipts', 'R0ReceiptAnchor', ANCHOR], ['Enclaves', 'R0AttestationRegistry', REGISTRY]] as const).map(([what, name, a]) => h('div', { class: 'row' },
  h('div', {}, h('b', {}, what), h('div', { class: 'sub' }, name)), h('div', { class: 'mono' }, a),
  h('div', { class: 'links' }, out(`${SOURCES}/${a}`, 'Source on Sourcify'), out(`${EXPLORER}/address/${a}`, 'Basescan')))));

mountCheck($('check'), { [NETS.base.id]: NET.key === 'base' ? reader : new Reader(NETS.base), [NETS.sepolia.id]: NET.key === 'sepolia' ? reader : new Reader(NETS.sepolia) });
paint();
refresh();
let lastRun = performance.now();
const tick = () => { if (!document.hidden && performance.now() - lastRun >= REFRESH - 500) { lastRun = performance.now(); refresh(); } };
setInterval(tick, 5000);
document.addEventListener('visibilitychange', tick);
