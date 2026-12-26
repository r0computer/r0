// AZZLE-verify: the one-command check. Reads a delivery (a folder or an https link), and with --task-id reads the
// submitted workHash and the posted task text from Base itself, then runs the offline verifier. Ends with one line:
// VALID or NOT VALID and one plain reason. The chain and the files come in through small interfaces so the tests can
// change any single byte without a network.
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { verifyDelivery, type AzzleReceipt, type Result } from './verify.ts';
import { receiptHashOf, sha256Hex0x, dec } from './proof.ts';
import { CouldNotCheck, isCouldNotCheck, isNotOnBase } from './errors.ts';

export interface Submission { index: number; worker: string; workHash: string }
/** What Base says about one task: its posted text (null when none is onchain) and every submission. */
export interface ChainFacts { taskId: string; scope: string | null; submissions: Submission[]; contract: string }
export interface ChainReader { read(taskId: string): Promise<ChainFacts> }
/** A delivery's files by name: a folder or an https link. */
export interface Source { label: string; get(name: string): Promise<Uint8Array> }

export interface CheckOptions { taskId?: string; task?: string; hash?: string; requireMeasuredModel?: boolean }
export interface CheckResult {
  valid: boolean;
  /** one plain sentence: why it is valid, or the first thing that is not */
  reason: string;
  /** true when the task text is needed and is neither onchain nor given (exit code 2) */
  needTask?: boolean;
  /** AZZLE-err: true when the network, an RPC or a download failed, so nothing was decided (COULD NOT CHECK, exit 3) */
  couldNotCheck?: boolean;
  /** the hash chain from Base to the files, one line each */
  chain: string[];
  res?: Result;
}

const MAX_FILE = 32 * 1024 * 1024;
const H32 = /^0x[0-9a-fA-F]{64}$/;
const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;

export function folderSource(dir: string): Source {
  // Files are read from the folder by their file name only (never a path out of it).
  return { label: dir, get: async (name) => new Uint8Array(await readFile(path.join(dir, path.basename(name)))) };
}

/** An https link to a delivery folder. A GitHub folder link (github.com/O/R/tree/REF/PATH) is read from
 *  raw.githubusercontent.com; any other link is used as the folder's base address. */
export function urlSource(link: string, fetchImpl: typeof fetch = fetch): Source {
  let u: URL;
  try { u = new URL(link); } catch { throw new Error(`not a link: ${link}`); }
  if (u.protocol !== 'https:') throw new Error('only https links are read');
  let base = u.href.replace(/[?#].*$/, '').replace(/\/+$/, '');
  const gh = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:tree|blob)\/(.+)$/.exec(base);
  if (gh) base = `https://raw.githubusercontent.com/${gh[1]}/${gh[2]}/${gh[3]}`;
  if (/\/(receipt\.json|work\.md|proof\.json)$/.test(base)) base = base.replace(/\/[^/]+$/, '');
  return {
    label: link,
    async get(name) {
      const url = `${base}/${encodeURIComponent(path.posix.basename(name))}`;
      // AZZLE-err: no answer, a timeout, a server error or rate limit is COULD NOT CHECK, tried twice; a 404 or
      // another 4xx is the delivery as published at that link.
      let r: Response | undefined, why = '';
      for (let i = 0; i < 2 && !r; i++) {
        try {
          const x = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
          if (x.status >= 500 || x.status === 429) why = `${x.status} from ${url}`; else r = x;
        } catch (e: any) { why = `${url}: ${e?.name === 'TimeoutError' ? 'no answer in 30 s' : e?.cause?.code ?? e?.message ?? e}`; }
      }
      if (!r) throw new CouldNotCheck(`${name} could not be downloaded (${why})`);
      if (!r.url.startsWith('https://')) throw new Error(`${name}: the link left https`);
      if (!r.ok) throw new Error(`${name}: ${r.status} from ${url}`);
      if (Number(r.headers.get('content-length') ?? 0) > MAX_FILE) throw new Error(`${name} is larger than 32 MB`);
      const b = new Uint8Array(await r.arrayBuffer());
      if (b.length > MAX_FILE) throw new Error(`${name} is larger than 32 MB`);
      return b;
    },
  };
}

export async function checkDelivery(src: Source, o: CheckOptions, chain?: ChainReader): Promise<CheckResult> {
  const lines: string[] = [];
  const no = (reason: string, res?: Result): CheckResult => ({ valid: false, reason, chain: lines, res });
  const couldNot = (e: any): CheckResult => ({ valid: false, couldNotCheck: true, reason: String(e?.message ?? e), chain: lines });

  let receipt: AzzleReceipt;
  try { receipt = JSON.parse(dec.decode(await src.get('receipt.json'))); } catch (e: any) { return isCouldNotCheck(e) ? couldNot(e) : no(`receipt.json could not be read as JSON (${e?.message ?? e})`); }
  if (!receipt || typeof receipt !== 'object' || !Array.isArray(receipt.artifacts)) return no('receipt.json is not an Azzle receipt (no artifacts list)');
  const named = (n: string) => String(receipt.artifacts.find((a: any) => path.posix.basename(String(a?.uri)) === n)?.uri ?? n);
  let work: Uint8Array, proof: Uint8Array;
  try { work = await src.get(named('work.md')); proof = await src.get(named('proof.json')); } catch (e: any) { return isCouldNotCheck(e) ? couldNot(e) : no(`the delivery is incomplete: ${e?.message ?? e}`); }

  // The submitted workHash and the task: from Base when a task id is given, otherwise from the options.
  let task = o.task, hash = o.hash, taskFrom = 'the task file';
  if (o.taskId) {
    if (!chain) throw new Error('no chain reader');
    if (receipt.taskId !== o.taskId) return no(`the receipt is for task ${receipt.taskId}, not ${o.taskId}`);
    let f: ChainFacts;
    // AZZLE-err: only an answer from Base that fails the check is NOT VALID; any other failure is COULD NOT CHECK.
    try { f = await chain.read(o.taskId); } catch (e: any) {
      if (isNotOnBase(e)) return no(e.message);
      return couldNot(isCouldNotCheck(e) ? e : new CouldNotCheck(`Base could not be read (${e?.message ?? e})`));
    }
    if (f.scope) {
      if (o.task !== undefined && o.task !== f.scope) return no(`the task file is not the task text posted on Base for ${o.taskId}`);
      task = f.scope; taskFrom = 'Base';
      lines.push(`task text      read from Base (${o.taskId}, ${new TextEncoder().encode(f.scope).length} bytes)`);
    } else if (o.task === undefined) {
      return { valid: false, needTask: true, reason: `the task text of ${o.taskId} is not on Base; pass the task exactly as posted with --task FILE`, chain: lines };
    } else lines.push(`task text      not on Base; taken from --task`);
    const w = String(receipt.worker ?? '').toLowerCase();
    const mine = f.submissions.filter((s) => s.worker.toLowerCase() === w);
    if (!mine.length) return no(`the receipt's worker ${receipt.worker} has no submission on Base for ${o.taskId} (${f.submissions.length} submissions there)`);
    const rh = receiptHashOf(receipt as any).toLowerCase();
    const sub = mine.find((s) => s.workHash.toLowerCase() === rh) ?? mine[0];
    lines.push(`workHash       ${sub.workHash} on Base (submission ${sub.index} to ${f.contract}, by ${sub.worker})`);
    if (hash !== undefined && hash.toLowerCase() !== sub.workHash.toLowerCase()) return no(`--hash ${hash} is not the workHash submitted on Base (${sub.workHash})`);
    hash = sub.workHash;
  } else if (hash !== undefined) lines.push(`workHash       ${hash} (given with --hash, not read from Base)`);
  if (task === undefined) return { valid: false, needTask: true, reason: 'pass --task-id to read the task from Base, or --task FILE', chain: lines };

  const rh = receiptHashOf(receipt as any);
  lines.push(`receiptHash    ${rh} = keccak256 of receipt.json (keys sorted, receiptHash left out)${hash === undefined ? '' : hash.toLowerCase() === rh.toLowerCase() ? ': the same as the workHash' : ': NOT the workHash'}`);
  for (const [n, b] of [['work.md', work], ['proof.json', proof]] as const) {
    const listed = receipt.artifacts.find((a: any) => path.posix.basename(String(a?.uri)) === n)?.hash;
    const got = sha256Hex0x(b);
    lines.push(`receipt lists  ${n.padEnd(10)} sha256 ${listed && H32.test(listed) ? short(listed) : '(none)'}; the file is ${short(got)}${String(listed).toLowerCase() === got ? ': the same' : ': DIFFERENT'}`);
  }

  const res = await verifyDelivery({ receipt, work, proof }, { task, hash, requireMeasuredModel: o.requireMeasuredModel });
  if (!res.valid) {
    const bad = res.steps.find((s) => !s.ok);
    return no(bad ? `${bad.detail} (${bad.id})` : 'not valid', res);
  }
  lines.push(`proof          names ${receipt.taskId} and ${String(receipt.worker).toLowerCase()}; the enclave key from the hardware evidence signed the request and the reply; the request is the task from ${taskFrom}; the reply is work.md`);
  const onBase = o.taskId ? 'the workHash on Base is the hash of this receipt, the receipt covers this work and this proof, and ' : '';
  return { valid: true, chain: lines, res, reason: `${onBase}the work is the unchanged reply of an attested enclave (${res.model}, ${res.modelMeasured ? 'model measured' : 'model named by the operator'}) to exactly the posted task. Quality is not assessed.` };
}
