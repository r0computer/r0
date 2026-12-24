// TRACK-zk: card format, tree, and real proofs with the shipped circuit and verification key (WebAssembly prover,
// as in the browser; Node backend). The checker builds public inputs from the card itself (publicInputs()).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { Barretenberg, BackendType } from '@aztec/bb.js';
import { Noir } from '@noir-lang/noir_js';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { hashMessage, hexToBytes, recoverPublicKey, keccak256, bytesToHex, type Hex } from 'viem';
import { pathFromNodes, rootHex } from '../src/lib/trackTree.ts';
import { oldWalletText, newWalletText, publicInputs, lowS, parseTrackCard, decodeTrackCard, encodeTrackCard, newWalletSigned, proofToB64, sha256Hex, parseList, PROOF_BYTES, FIELD, type TrackCard } from '../src/lib/trackCard.ts';
import { TRACK_PINS } from '../src/lib/trackPins.ts';
// @ts-ignore plain ESM tool
import { treeRoot, treeNodes } from '../../../tools/track-tree.mjs';

const P = new URL('../public/track/', import.meta.url).pathname;
const SETTINGS = { ipaAccumulation: false, oracleHashType: 'poseidon2', disableZk: false, optimizedSolidityVerifier: false };
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const circuitText = readFileSync(P + 'circuit.json', 'utf8');
const circuit = JSON.parse(circuitText);
const vk = new Uint8Array(readFileSync(P + 'vk.bin'));
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

let api: Barretenberg; let nodes: Uint8Array;
const old = privateKeyToAccount(generatePrivateKey());
const others = Array.from({ length: 40 }, () => privateKeyToAccount(generatePrivateKey()).address.toLowerCase());
const list = [...others, old.address.toLowerCase()].sort();
let root = '';

async function witnessFor(sig: Hex, wallet: string, r = root, l = list) {
  const s = lowS(sig);
  const msgHash = hashMessage(oldWalletText(r));
  const pub = hexToBytes(await recoverPublicKey({ hash: msgHash, signature: s }));
  const a = '0x' + keccak256(pub.slice(1)).slice(26);
  const p = pathFromNodes(l === list ? nodes : await treeNodes(l), l.length, Math.max(0, l.indexOf(a)));
  const arr = (b: Uint8Array) => Array.from(b);
  return new Noir(circuit).execute({
    pub_x: arr(pub.slice(1, 33)), pub_y: arr(pub.slice(33, 65)), sig: arr(hexToBytes(s).slice(0, 64)),
    path: p.siblings.map(rootHex), index_bits: p.bits, root: r, msg_hash: arr(hexToBytes(msgHash)), new_wallet: wallet,
  });
}
async function prove(sig: Hex, wallet: string) {
  const { witness, returnValue } = await witnessFor(sig, wallet);
  const r = await api.circuitProve({ witness: gunzipSync(witness), circuit: { name: 'r0_track', bytecode: gunzipSync(Buffer.from(circuit.bytecode, 'base64')), verificationKey: vk }, settings: SETTINGS });
  const proof = new Uint8Array(r.proof.length * 32); r.proof.forEach((f, i) => proof.set(f, i * 32));
  return { tag: rootHex(BigInt(returnValue as string)), proof };
}
async function verify(c: Pick<TrackCard, 'list' | 'wallet' | 'tag' | 'proof'>) {
  const p = Buffer.from(c.proof.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  const frs: Uint8Array[] = []; for (let i = 0; i < p.length; i += 32) frs.push(new Uint8Array(p.subarray(i, i + 32)));
  try { return (await api.circuitVerify({ verificationKey: vk, publicInputs: publicInputs(c).map((x) => hexToBytes(x as Hex)), proof: frs, settings: SETTINGS })).verified; } catch { return false; }
}

beforeAll(async () => {
  api = await Barretenberg.new({ threads: 4, backend: BackendType.Wasm, skipSrsInit: true });
  await api.srsInitSrs({ pointsBuf: new Uint8Array(readFileSync(P + 'g1.dat')), numPoints: 2 ** 16, g2Point: new Uint8Array(readFileSync(P + 'g2.dat')) });
  root = await treeRoot(list);
  nodes = await treeNodes(list);
}, 120_000);
afterAll(async () => { await api?.destroy(); });

describe('track files', () => {
  it('match their pins', () => {
    expect(sha(circuitText)).toBe(TRACK_PINS.circuit);
    expect(sha(vk)).toBe(TRACK_PINS.vk);
    expect(sha(readFileSync(P + 'g1.dat'))).toBe(TRACK_PINS.g1);
    expect(sha(readFileSync(P + 'g2.dat'))).toBe(TRACK_PINS.g2);
    expect(sha(readFileSync(P + 'lists/index.json'))).toBe(TRACK_PINS.lists);
  });
  it('published lists match the index and their roots', async () => {
    const idx = JSON.parse(readFileSync(P + 'lists/index.json', 'utf8'));
    for (const l of idx.lists.filter((x: any) => x.published)) {
      const body = readFileSync(P + `lists/${l.id}.json`, 'utf8');
      expect(sha(body)).toBe(l.sha256);
      const a = parseList(body, l);
      expect(a.length).toBeGreaterThanOrEqual(idx.minSize);
      expect(await treeRoot(a)).toBe(l.root);
      expect(BigInt(l.root) < FIELD).toBe(true);
      const nd = new Uint8Array(readFileSync(P + `lists/${l.id}.nodes`));
      expect(sha(nd)).toBe(l.nodesSha256);
      expect(rootHex(pathFromNodes(nd, a.length, a.length - 1).root)).toBe(l.root);
    }
  }, 300_000);
});

describe('track tree', () => {
  it('app path gives the same root as the public script, for odd and even sizes', async () => {
    for (const i of [0, 7, list.length - 1]) expect(rootHex(pathFromNodes(nodes, list.length, i).root)).toBe(root);
    for (const n of [1, 2, 3, 40]) { const l = list.slice(0, n); const nd = await treeNodes(l); expect(rootHex(pathFromNodes(nd, n, n - 1).root)).toBe(await treeRoot(l)); }
    expect(() => pathFromNodes(nodes.subarray(32), list.length, 0)).toThrow();
  });
});

describe('track proof', () => {
  const fresh = privateKeyToAccount(generatePrivateKey()).address.toLowerCase();
  let card: TrackCard;
  const newAcct = privateKeyToAccount(generatePrivateKey());
  it('an honest card checks', async () => {
    const sig = await old.signMessage({ message: oldWalletText(root) });
    const m = await prove(sig, fresh);
    expect(m.proof.length).toBe(PROOF_BYTES);
    const base = { v: 1 as const, kind: 'r0-track' as const, list: { id: 'test', root }, wallet: newAcct.address.toLowerCase(), tag: m.tag, proof: proofToB64(m.proof), sig: '' };
    // proof was made for `fresh`; a card for another wallet must not check
    expect(await verify(base)).toBe(false);
    const m2 = await prove(sig, base.wallet);
    card = { ...base, tag: m2.tag, proof: proofToB64(m2.proof) };
    card.sig = (await newAcct.signMessage({ message: newWalletText(card, await sha256Hex(m2.proof)) })).toLowerCase();
    expect(await verify(card)).toBe(true);
    expect(await newWalletSigned(card)).toBe(true);
    expect(decodeTrackCard(encodeTrackCard(card))).toEqual(card);
    // same wallet, same list -> same tag (deterministic signatures)
    expect(m2.tag).toBe(m.tag);
  }, 180_000);
  it('changed tag, list root or wallet do not check', async () => {
    expect(await verify({ ...card, tag: rootHex(BigInt(card.tag) ^ 1n) })).toBe(false);
    expect(await verify({ ...card, list: { id: 'test', root: rootHex(BigInt(root) ^ 1n) } })).toBe(false);
    expect(await verify({ ...card, wallet: fresh })).toBe(false);
    const p = proofFromCard(card); p[100] ^= 1;
    expect(await verify({ ...card, proof: proofToB64(p) })).toBe(false);
  }, 120_000);
  it('the new wallet signature is bound to the proof', async () => {
    const p = proofFromCard(card); p[5000] ^= 1;
    expect(await newWalletSigned({ ...card, proof: proofToB64(p) })).toBe(false);
    const other = privateKeyToAccount(generatePrivateKey());
    expect(await newWalletSigned({ ...card, sig: (await other.signMessage({ message: 'x' })).toLowerCase() })).toBe(false);
  });
  it('a high-s signature gives the same tag as its low-s twin', async () => {
    const sig = await old.signMessage({ message: oldWalletText(root) });
    const b = hexToBytes(sig);
    const s = BigInt(bytesToHex(b.slice(32, 64)));
    const high = (sig.slice(0, 66) + (N - s).toString(16).padStart(64, '0') + (b[64] === 27 ? '1c' : '1b')) as Hex;
    expect(lowS(high)).toBe(sig);
    const { returnValue } = await witnessFor(high, card.wallet);
    expect(rootHex(BigInt(returnValue as string))).toBe(card.tag);
  }, 60_000);
  // SA-trackfuzz: a changed card must be refused (shape, list, signature or proof) or read as exactly the honest card.
  it('a tag or root one field modulus higher is refused before and by the proof engine', async () => {
    const t = BigInt(card.tag), r = BigInt(root);
    expect(t + FIELD < 2n ** 256n && r + FIELD < 2n ** 256n).toBe(true);
    for (const c of [{ ...card, tag: rootHex(t + FIELD) }, { ...card, list: { ...card.list, root: rootHex(r + FIELD) } }]) {
      expect(() => parseTrackCard(JSON.stringify(c))).toThrow(/spelling|form/);
      expect(await verify(c)).toBe(false); // the engine refuses non-canonical public inputs as well
    }
  }, 60_000);
  it('fuzz: 400 changed links and 300 changed fields are refused or read as the honest card', async () => {
    let seed = 0x5eed; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 8) % n; };
    const AL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const honest = JSON.stringify(card);
    const out = { refused: 0, failed: 0, same: 0, resigned: 0, sigOnly: 0, sameLink: 0 };
    async function judge(get: () => TrackCard, src: 'link' | 'field' = 'field') {
      let c: TrackCard;
      try { c = get(); } catch { out.refused++; return; }
      if (JSON.stringify(c) === honest) { out.same++; if (src === 'link') out.sameLink++; return; }
      // the viewer's checks: published list (id and root), new wallet signature, proof
      const listOk = c.list.id === card.list.id && c.list.root === card.list.root;
      const ok = listOk && (await newWalletSigned(c)) && (await verify(c));
      expect(ok, `a changed card checked: ${JSON.stringify(c).slice(0, 200)}`).toBe(false);
      out.failed++;
      // the card's maker holds the new wallet and can sign any change: then the list and the proof must still refuse it
      if (listOk) {
        const r: TrackCard = { ...c, sig: (await newAcct.signMessage({ message: newWalletText(c, await sha256Hex(proofFromB64Card(c))) })).toLowerCase() };
        if (JSON.stringify(r) === honest) { out.sigOnly++; return; } // only the signature was changed: re-signing gives the honest card
        expect(await verify(r), `a re-signed changed card checked: ${JSON.stringify(c).slice(0, 200)}`).toBe(false);
        out.resigned++;
      }
    }
    const link = encodeTrackCard(card);
    for (let k = 0; k < 400; k++) {
      let h = link.slice(5);
      for (let e = 1 + rnd(3); e > 0; e--) {
        const i = rnd(h.length), op = rnd(4);
        h = op === 0 ? h.slice(0, i) + AL[rnd(64)] + h.slice(i + 1) : op === 1 ? h.slice(0, i) + h.slice(i + 1) : op === 2 ? h.slice(0, i) + AL[rnd(64)] + h.slice(i) : h.slice(0, i) + h.slice(i + 1, i + 2) + h[i] + h.slice(i + 2);
      }
      await judge(() => decodeTrackCard('#/tc/' + h), 'link');
    }
    const hexFlip = (x: string) => { const i = 2 + rnd(x.length - 2); const d = '0123456789abcdef'[rnd(16)]; return x.slice(0, i) + d + x.slice(i + 1); };
    const fields = ['tag', 'root', 'wallet', 'sig', 'proof', 'proofTail', 'id'] as const;
    for (let k = 0; k < 300; k++) {
      const f = fields[rnd(fields.length)];
      const c: any = JSON.parse(honest);
      if (f === 'root') c.list.root = hexFlip(c.list.root);
      else if (f === 'id') c.list.id = ['test2', 'launch-a-3plus', 'tes', 'Test'][rnd(4)];
      else if (f === 'proof') { const p = proofFromCard(card); p[rnd(p.length)] ^= 1 << rnd(8); c.proof = proofToB64(p); }
      else if (f === 'proofTail') c.proof = c.proof.slice(0, -1) + AL[rnd(64)]; // other spellings of the last bits
      else c[f] = hexFlip(c[f]);
      await judge(() => parseTrackCard(JSON.stringify(c)));
    }
    console.log('SA-trackfuzz', JSON.stringify(out));
    expect(out.refused + out.failed + out.same).toBe(700);
    expect(out.refused).toBeGreaterThan(100);
    expect(out.failed).toBeGreaterThan(100);
    expect(out.resigned).toBeGreaterThan(40);
  }, 900_000);
  it('a wallet outside the list cannot make a witness', async () => {
    const outsider = privateKeyToAccount(generatePrivateKey());
    await expect(witnessFor(await outsider.signMessage({ message: oldWalletText(root) }), card.wallet)).rejects.toThrow();
  }, 60_000);
  it('a signature over another text cannot make a witness', async () => {
    await expect(witnessFor(await old.signMessage({ message: oldWalletText(rootHex(1n)) }), card.wallet)).rejects.toThrow();
  }, 60_000);
});

function proofFromB64Card(c: TrackCard) { return proofFromCard(c); }
function proofFromCard(c: TrackCard) { return new Uint8Array(Buffer.from(c.proof.replace(/-/g, '+').replace(/_/g, '/'), 'base64')); }

describe('track card parsing (hostile input)', () => {
  const ok = { v: 1, kind: 'r0-track', list: { id: 'launch-a-3plus', root: '0x' + '1'.repeat(64) }, wallet: '0x' + 'a'.repeat(40), tag: '0x' + '2'.repeat(64), proof: proofToB64(new Uint8Array(PROOF_BYTES)), sig: '0x' + '3'.repeat(130) };
  it('reads a well-formed card', () => { expect(parseTrackCard(JSON.stringify(ok)).wallet).toBe(ok.wallet); });
  for (const [name, bad] of [
    ['extra field', { ...ok, note: 'hi' }],
    ['upper-case wallet', { ...ok, wallet: '0x' + 'A'.repeat(40) }],
    ['short tag', { ...ok, tag: '0x12' }],
    ['other version', { ...ok, v: 2 }],
    ['list with extra field', { ...ok, list: { ...ok.list, text: 'best ever' } }],
    ['list id with markup', { ...ok, list: { ...ok.list, id: '<img src=x>' } }],
    ['short proof', { ...ok, proof: proofToB64(new Uint8Array(100)) }],
    ['proof not base64url', { ...ok, proof: '!!!' }],
    ['short signature', { ...ok, sig: '0x12' }],
    ['tag at the field modulus', { ...ok, tag: '0x' + FIELD.toString(16).padStart(64, '0') }],
    ['list root above the field modulus', { ...ok, list: { ...ok.list, root: '0x' + 'f'.repeat(64) } }],
    ['proof with other trailing bits', { ...ok, proof: proofToB64(new Uint8Array(PROOF_BYTES)).slice(0, -1) + 'B' }],
  ] as const) it(`refuses: ${name}`, () => { expect(() => parseTrackCard(JSON.stringify(bad))).toThrow(); });
  it('refuses oversize input and bad links', () => {
    expect(() => parseTrackCard('x'.repeat(50_000))).toThrow();
    expect(() => decodeTrackCard('#/tc/%%%')).toThrow();
    expect(() => decodeTrackCard('#/lc/abc')).toThrow();
  });
  it('the old-wallet text names the list and no new wallet', () => {
    const t = oldWalletText(ok.list.root);
    expect(t).toContain(ok.list.root);
    expect(t).not.toMatch(/0x[0-9a-f]{40}(?![0-9a-f])/);
  });
});
