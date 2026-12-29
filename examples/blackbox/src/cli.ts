#!/usr/bin/env node
// blackbox: a flight recorder for AI agents, on r0. One file, Node 22, nothing to install.
//   node blackbox.mjs start [--port 8790] [--free | --pool FILE] [--strict]   run the r0 endpoint; every answer's receipt is kept
//   node blackbox.mjs list [--all]                                           each answer in plain words (newest 20 unless --all)
//   node blackbox.mjs show N                                                 one answer in full, with its proof link
//   node blackbox.mjs check                                                  verify every receipt (signatures, text, Base)
//   node blackbox.mjs pack WORK... --out DIR [--from A --to B] [--on DIR] [--text work|none] [--stamp --key-file F]
//   node blackbox.mjs open DIR [--wait SECONDS]                              check a handoff before building on it
//   node blackbox.mjs handoff-demo                                           both sides, on the public free credits
// Options for list, show and check: --file FILE (default ~/.r0/receipts.jsonl), --api URL (default app.r0.computer/api).
import { readEntries, receiptsFile, asked, answered, told, short, when, net, onBase, baseWords, proofLink, txLink, type Entry } from './box.ts';

const argv = process.argv.slice(2);
const cmd = argv.shift();
const flag = (k: string) => { const i = argv.indexOf('--' + k); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const bool = (k: string) => { const i = argv.indexOf('--' + k); if (i < 0) return false; argv.splice(i, 1); return true; };
const USAGE = `blackbox: a flight recorder for AI agents, on r0
  node blackbox.mjs start [--port 8790] [--free | --pool FILE] [--strict]
      runs the r0 endpoint on http://127.0.0.1:8790/v1 (OpenAI-compatible); every answer's receipt goes to ~/.r0/receipts.jsonl
  node blackbox.mjs list [--all]     each answer: time, model, what was asked, what was answered, on Base yes or not yet
  node blackbox.mjs show N           one answer in full, with its link on proof.r0.computer (the link holds hashes only)
  node blackbox.mjs check            verify every receipt: r0's signatures, the text against its hash, the batch on Base
  options for list, show, check: --file FILE, --api URL

Handing work to another agent:
  node blackbox.mjs pack WORK... --out DIR [--from NAME] [--to NAME] [--on PREVIOUS_DIR] [--text work|none]
      copies the work files, the receipts of the calls they came from and handoff.json (fingerprints, receipts, from,
      to, time) into DIR, then puts the fingerprint of handoff.json on Base with one last short call on r0.
      --text work (default) keeps the conversation of those calls; --text none keeps hashes only.
      --stamp --key-file FILE [--network base]: work made on another model: a paid timestamp instead, no box.
  node blackbox.mjs open DIR [--wait 90]
      checks the files, every receipt and the fingerprint on Base, and says where each file came from.
      exit 0 good, 1 changed or failed, 3 could not check.
  node blackbox.mjs handoff-demo     agent A writes code, packs it; agent B checks it and builds on it (about 2 minutes)
  Calls are paid with R0_CODE, R0_CREDITS_FILE or R0_PRIVATE_KEY_FILE if set, else the public free credits.`;

async function main(): Promise<number> {
  if (cmd === 'start') {
    // The r0 endpoint itself (the same code as `r0 endpoint`). With no way to pay given, the public free tier.
    const args = [...argv];
    if (!args.some((a) => ['--free', '--pool', '--key-file'].includes(a)) && !process.env.R0_CODE) args.push('--free');
    const { main: r0 } = await import('../../../packages/cli/src/r0.ts');
    console.log('blackbox: recording; open it with: node blackbox.mjs list');
    // r0 endpoint also prints a setup block for one coding tool; not needed here
    return r0(['endpoint', ...args], (l) => { if (!l.startsWith('OpenCode:')) console.log(l); });
  }
  if (cmd === 'pack' || cmd === 'open' || cmd === 'handoff-demo') return handoffCmd(cmd);
  const file = flag('file') ?? receiptsFile();
  const n = net({ api: flag('api') });
  if (cmd === 'list') {
    const all = bool('all');
    const entries = readEntries(file);
    if (!entries.length) { console.log(`No answers recorded yet in ${file}. Start the box (node blackbox.mjs start) and ask through it.`); return 0; }
    const shown = all ? entries : entries.slice(-20);
    console.log(`${file}: ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}${shown.length < entries.length ? `, the newest ${shown.length} (--all for every one)` : ''}\n`);
    for (const e of shown) await listOne(e, n);
    console.log('More on one answer: node blackbox.mjs show N');
    return 0;
  }
  if (cmd === 'show') {
    const want = Number(argv[0]);
    const e = readEntries(file).find((x) => x.n === want);
    if (!Number.isInteger(want) || !e) { console.log(`No entry ${argv[0] ?? ''} in ${file}; the numbers are in: node blackbox.mjs list`); return 2; }
    if (!e.receipt) { console.log(`${e.n}  ${e.broken}`); return 1; }
    const r = e.receipt, c = r.core;
    const o = await onBase(r, n);
    console.log(`Entry ${e.n}\n`);
    console.log(`time       ${when(c.answeredAt)} (answered), enclave checked ${when(c.verifiedAt)}`);
    console.log(`model      ${c.model} (provider ${c.provider})${c.demo ? ' DEMO, not a real enclave' : ''}`);
    if (c.measurement) console.log(`enclave    measurement ${c.measurement}`);
    if (c.checked) console.log(`checked    before sending: ${c.checked.state}; ${c.checked.checks.split(',').join(', ')}`);
    console.log(`\nWhat it was told (${told(r).length} message${told(r).length === 1 ? '' : 's'}):`);
    for (const m of told(r)) console.log(`  [${m.role}] ${m.role === 'system' ? short(m.content, 600) : m.content}`);
    console.log(`\nWhat it said:\n  ${answered(r)}`);
    if (r.content?.reasoning) console.log(`\nIts reasoning (shortened):\n  ${short(r.content.reasoning, 600)}`);
    console.log(`\non Base     ${baseWords(o)}`);
    const tx = txLink(o);
    if (tx) console.log(`transaction ${tx}`);
    console.log(`receipt    ${r.receiptHash}`);
    console.log(`\nProof link (hashes only; the text above stays on this computer):\n${proofLink(r)}`);
    return 0;
  }
  if (cmd === 'check') {
    const entries = readEntries(file);
    if (!entries.length) { console.log(`No answers recorded yet in ${file}.`); return 0; }
    const { verifyReceiptFile } = await import('../../../packages/cli/src/sdk.ts');
    let ok = 0, warned = 0, waiting = 0, failed = 0, unsure = 0;
    for (const e of entries) {
      if (!e.receipt) { failed++; console.log(`FAIL  ${e.n}  ${e.broken}`); continue; }
      let res;
      try { res = await verifyReceiptFile(e.receipt, { api: n.api, fetchImpl: n.fetchImpl, rpc: n.rpc, rpcBase: n.rpcBase }); }
      catch (err: any) { unsure++; console.log(`?     ${e.n}  could not check: ${String(err?.message ?? err).slice(0, 100)}`); continue; }
      const bad = res.checks.filter((c) => c.status === 'fail');
      const warn = res.checks.filter((c) => c.status === 'warn' && c.id !== 'anchor'); // the batch is said on the line itself
      const head = `${e.n}  ${when(e.receipt.core.answeredAt)}  ${e.receipt.core.model}`;
      const base = res.anchor ? baseWords(res.anchor) : 'not checked';
      if (bad.length) { failed++; console.log(`FAIL  ${head}\n      ${bad.map((c) => `failed check: ${c.label}${c.detail ? ` (${short(c.detail, 120)})` : ''}`).join('\n      ')}`); continue; }
      const pending = res.anchor?.state === 'pending', unknown = !res.anchor || res.anchor.state === 'unknown' || res.anchor.state === 'before';
      if (pending) waiting++; else if (unknown) unsure++; else if (warn.length) warned++; else ok++;
      console.log(`${pending ? 'wait' : unknown ? '?   ' : warn.length ? 'warn' : 'ok  '}  ${head}  on Base: ${base}${warn.map((c) => `\n      note: ${c.label}: ${short(c.detail ?? '', 120)}`).join('')}`);
    }
    console.log(`\n${entries.length} entries: ${ok} valid and on Base, ${warned} valid and on Base with a warning, ${waiting} valid and waiting for the next batch, ${unsure} not on Base as far as could be checked now, ${failed} failed.`);
    return failed ? 1 : unsure ? 3 : 0;
  }
  console.log(USAGE);
  return cmd === undefined || cmd === 'help' || cmd === '--help' ? 0 : 2;
}

async function handoffCmd(c: string): Promise<number> {
  const H = await import('./handoff.ts'), R = await import('./handoffRun.ts');
  const api = flag('api');
  if (c === 'handoff-demo') return R.demo({ api, dir: flag('dir') });
  if (c === 'open') {
    const wait = Number(flag('wait') ?? 90);
    const dir = argv[0];
    if (!dir) { console.log('usage: node blackbox.mjs open DIR [--wait SECONDS]'); return 2; }
    const res = await H.openHandoff(dir, await R.realDeps({ api, waitMs: Math.max(0, wait) * 1000, log: (l) => console.log(l) }));
    for (const l of res.lines) console.log(l);
    return res.code;
  }
  // pack
  const out = flag('out'), from = flag('from') ?? 'sender', to = flag('to') ?? 'receiver', on = flag('on'), box = flag('box') ?? receiptsFile();
  const text = (flag('text') ?? 'work') as 'work' | 'none', stamp = bool('stamp'), keyFile = flag('key-file'), network = flag('network') as 'base' | undefined;
  if (!out || !argv.length) { console.log('usage: node blackbox.mjs pack WORK... --out DIR [--from NAME] [--to NAME] [--on PREVIOUS_DIR] [--text work|none] [--stamp --key-file FILE]'); return 2; }
  if (text !== 'work' && text !== 'none') { console.log('--text is work or none'); return 2; }
  if (stamp && !keyFile) { console.log('--stamp needs --key-file FILE (the wallet that pays for the timestamp)'); return 2; }
  const plan = H.planPack(argv, stamp ? undefined : box, on);
  if (!stamp && text === 'work' && plan.calls) {
    console.log(`This pack will hold the full text of ${plan.calls} call${plan.calls === 1 ? '' : 's'} from ${box} (what was asked and what was answered). Whoever gets the pack can read it. Use --text none for hashes only.`);
    if (plan.secret) { console.log(`Stopped: call ${plan.secret.receipt} in the pack holds what looks like ${plan.secret.what}. Nothing was written. Remove it, or pack with --text none.`); return 1; }
  }
  const { hash } = H.writePack({ plan, out, from, to, text, seal: stamp ? 'stamp' : 'r0', before: on });
  console.log(`Packed ${plan.files.length} file${plan.files.length === 1 ? '' : 's'}${stamp ? '' : ` and ${plan.calls} receipt${plan.calls === 1 ? '' : 's'}`} into ${out}. Fingerprint of handoff.json: ${hash}`);
  try {
    if (stamp) { await R.stampWithNotary(out, hash, { keyFile: keyFile!, network, api }); console.log('Stamped: a paid timestamp of the fingerprint (stamp.json); it is on Base with the next batch.'); }
    else { await R.sealWithR0(out, hash, api); console.log("Sealed: one last short call on r0 carried the fingerprint (seal.json); its receipt goes into r0's next batch on Base, usually within a minute."); }
  } catch (e: any) { console.log(`The folder is written, but the fingerprint is NOT on Base: ${e?.message ?? e}`); return 3; }
  console.log(`The other agent checks it with: node blackbox.mjs open ${out}`);
  return 0;
}

async function listOne(e: Entry, n: ReturnType<typeof net>) {
  if (!e.receipt) { console.log(`${String(e.n).padStart(3)}  ${e.broken}\n`); return; }
  const r = e.receipt;
  console.log(`${String(e.n).padStart(3)}  ${when(r.core.answeredAt)}  ${r.core.model}${r.core.demo ? '  (DEMO)' : ''}`);
  console.log(`     asked:    ${short(asked(r))}`);
  console.log(`     answered: ${short(answered(r).replace('show N', `show ${e.n}`), 130)}`);
  console.log(`     on Base:  ${baseWords(await onBase(r, n))}\n`);
}

main().then((code) => process.exit(code), (e) => { console.error(`blackbox: ${e?.message ?? e}`); process.exit(3); });
