// TRACK-zk: the proof engine on this device. Every file comes from this origin under /track/ and is checked against
// its SHA-256 pin before use; the page's CSP (connect-src 'self') stops any other address anyway. One thread: the app
// is not cross-origin isolated, so browsers give WebAssembly no shared memory.
import { bytesToHex, hashMessage, hexToBytes, recoverPublicKey, type Hex } from 'viem';
import { TRACK_PINS, TRACK_POINTS } from './trackPins.ts';
import { pathFromNodes, rootHex } from './trackTree.ts';
import { oldWalletText, publicInputs, proofFromB64, lowS, type TrackCard } from './trackCard.ts';

const BASE = '/track/';
const SETTINGS = { ipaAccumulation: false, oracleHashType: 'poseidon2', disableZk: false, optimizedSolidityVerifier: false };

async function pinned(file: string, pin: string): Promise<Uint8Array> {
  const res = await fetch(BASE + file, { credentials: 'omit' });
  if (!res.ok) throw new Error(`${file} could not be loaded (${res.status}).`);
  const b = new Uint8Array(await res.arrayBuffer());
  const h = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource)), (x) => x.toString(16).padStart(2, '0')).join('');
  if (h !== pin) throw new Error(`${file} is not the file this app was built with; nothing was made.`);
  return b;
}

let mods: Promise<[typeof import('@aztec/bb.js'), typeof import('@noir-lang/noir_js')]> | undefined;
const load = () => (mods ??= Promise.all([import('@aztec/bb.js'), import('@noir-lang/noir_js')]));

async function api(points: 'all' | 'one') {
  const [{ Barretenberg, BackendType }] = await load();
  await pinned('bb/barretenberg.gzbin', TRACK_PINS.wasm); // bb fetches it itself next (from the HTTP cache)
  const [g1, g2] = await Promise.all([pinned('g1.dat', TRACK_PINS.g1), pinned('g2.dat', TRACK_PINS.g2)]);
  const a = await Barretenberg.new({ threads: 1, backend: BackendType.WasmWorker, wasmPath: BASE + 'bb/barretenberg.gzbin', skipSrsInit: true });
  await a.srsInitSrs(points === 'all' ? { pointsBuf: g1, numPoints: TRACK_POINTS, g2Point: g2 } : { pointsBuf: g1.subarray(0, 64), numPoints: 1, g2Point: g2 });
  return a;
}

export interface Made { tag: string; proof: Uint8Array; ms: { witness: number; prove: number; check: number } }

/** Make the proof. `addresses` and `nodes` are the whole list and its whole tree (read in full, the same bytes for
 *  everyone), `sig` the old wallet's signature over oldWalletText(root). Nothing here sends anything: the inputs stay
 *  in this tab and in the proof engine's worker. */
export async function makeProof(addresses: string[], nodes: Uint8Array, root: string, sig: Hex, wallet: string, step: (s: string) => void = () => {}): Promise<Made> {
  const s = lowS(sig);
  const msgHash = hashMessage(oldWalletText(root));
  const pub = hexToBytes(await recoverPublicKey({ hash: msgHash, signature: s }));
  const { keccak256 } = await import('viem');
  const oldAddr = '0x' + keccak256(pub.slice(1)).slice(26);
  const index = addresses.indexOf(oldAddr);
  if (index < 0) throw new Error('The wallet that signed is not in this list. Nothing was made.');
  const p = pathFromNodes(nodes, addresses.length, index);
  if (rootHex(p.root) !== root) throw new Error('The list file does not give the list root it names. Nothing was made.');
  const [circuitBytes, vk] = await Promise.all([pinned('circuit.json', TRACK_PINS.circuit), pinned('vk.bin', TRACK_PINS.vk)]);
  const circuit = JSON.parse(new TextDecoder().decode(circuitBytes));
  const [, { Noir }] = await load();
  const arr = (b: Uint8Array) => Array.from(b);
  const sb = hexToBytes(s);
  step('Working out the inputs…');
  let t = performance.now();
  const { witness, returnValue } = await new Noir(circuit).execute({
    pub_x: arr(pub.slice(1, 33)), pub_y: arr(pub.slice(33, 65)), sig: arr(sb.slice(0, 64)),
    path: p.siblings.map(rootHex), index_bits: p.bits,
    root, msg_hash: arr(hexToBytes(msgHash)), new_wallet: wallet,
  });
  const witnessMs = performance.now() - t;
  const tag = rootHex(BigInt(returnValue as string));
  step('Making the proof on this device (this takes a while)…');
  const a = await api('all');
  try {
    const { gunzipSync } = await import('fflate');
    t = performance.now();
    const r = await a.circuitProve({ witness: gunzipSync(witness), circuit: { name: 'r0_track', bytecode: gunzipSync(Uint8Array.from(atob(circuit.bytecode), (c) => c.charCodeAt(0))), verificationKey: vk }, settings: SETTINGS });
    const prove = performance.now() - t;
    const proof = new Uint8Array(r.proof.length * 32);
    r.proof.forEach((f, i) => proof.set(f, i * 32));
    step('Checking the proof…');
    t = performance.now();
    const ok = await a.circuitVerify({ verificationKey: vk, publicInputs: publicInputs({ list: { id: '', root }, wallet, tag }).map((x) => hexToBytes(x as Hex)), proof: r.proof, settings: SETTINGS });
    if (!ok.verified) throw new Error('The proof did not check on this device. Nothing was made.');
    return { tag, proof, ms: { witness: witnessMs, prove, check: performance.now() - t } };
  } finally { await a.destroy(); }
}

/** Check a card's proof against the pinned verification key, with public inputs built here from the card. */
export async function checkProof(c: TrackCard): Promise<boolean> {
  const vk = await pinned('vk.bin', TRACK_PINS.vk);
  const a = await api('one');
  try {
    const p = proofFromB64(c.proof);
    const frs: Uint8Array[] = [];
    for (let i = 0; i < p.length; i += 32) frs.push(p.slice(i, i + 32));
    const r = await a.circuitVerify({ verificationKey: vk, publicInputs: publicInputs(c).map((x) => hexToBytes(x as Hex)), proof: frs, settings: SETTINGS });
    return r.verified === true;
  } catch { return false; } finally { await a.destroy(); }
}
