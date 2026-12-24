// SA-lcardfuzz: random changes to an honest launch card. Every changed card must either be refused (shape, offline check or a
// receipt verdict that is not "verified") or show exactly what the honest card shows, with the same signed receipts.
import { describe, it, expect } from 'vitest';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { ed25519 } from '@noble/curves/ed25519.js';
import { contentHash, receiptHash, newSalt, type Receipt, type ReceiptCore } from '../src/receipt.ts';
import { verifyReceiptLocal } from '../src/receiptCheck.ts';
import { partsOf, partsHash, normUses } from '../src/parts.ts';
import { shareVerdict, checkParts } from '../src/share.ts';
import { pqKeypair, pqSign, pqKeyId } from '../src/pqsig.ts';
import { bytesToHex, enc } from '../src/bytes.ts';
import { dateLine } from '../src/dateLine.ts';
import {
  LCARD_SYSTEM, NOTHING_PROMISED, planError, saysNothing, badWords, planSentences, suggestMessage, anotherMessage, changedMessage, checkMessage, lockMessage,
  parseLockMessage, parseSuggest, parseAnother, parseWarning, parseCheck, readbackMatches, isLcardSystem, makeCard, withToken, checkCard, encodeCard,
  decodeCard, parseCard, cardError, signText, asShare, citedReceipts, earlier, type Plan, type LaunchCard,
} from '../src/launchCard.ts';

const account = privateKeyToAccount(generatePrivateKey());
const pq = pqKeypair(new Uint8Array(32).fill(7));
const encKey = ed25519.utils.randomSecretKey();
const encPub = bytesToHex(ed25519.getPublicKey(encKey));
const cfg = { receiptSigner: account.address, receiptPqKeyId: pqKeyId(pq.publicKey) };
const W = '0x' + '1'.repeat(40), LOCK = '0x' + '2'.repeat(40);
const sys = `${dateLine(new Date('2026-12-24T12:00:00Z'))}\n\n${LCARD_SYSTEM}`;
const IDEA = 'A token for a small harbour town that funds its lighthouse museum.';

let t = 0;
async function receiptFor(user: string, answer: string, o: { system?: string; uses?: string[]; at?: string; model?: string } = {}): Promise<Receipt> {
  const wire = [{ role: 'system', content: o.system ?? sys }, { role: 'user', content: user }];
  const salt = newSalt(), rq = 'a'.repeat(64), rs = 'b'.repeat(64), text = `m:${rq}:${rs}`;
  const core: ReceiptCore = { v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: o.model ?? 'm', measurement: 'x', quoteHash: '', e2eeKey: encPub, verifiedAt: '2026-12-24T10:00:00Z',
    answeredAt: o.at ?? `2026-12-24T10:${String(t++).padStart(2, '0')}:00Z`, chatId: 'c1', contentHash: contentHash(salt, wire, answer), requestHash: rq, responseHash: rs, demo: false,
    checked: { state: 'verified', checks: 'tdx:pass,gpu:pass' } };
  core.enclaveSig = { text, signature: bytesToHex(ed25519.sign(enc.encode(text), encKey)), signing_key: encPub, algo: 'ed25519' };
  core.partsHash = partsHash(partsOf(salt, wire, answer, o.uses ?? ['persona']));
  const rh = receiptHash(core);
  return { format: 2, core, receiptHash: rh, r0: { signer: account.address, signature: await account.signMessage({ message: { raw: rh as any } }) }, r0pq: pqSign(rh, pq),
    salt: bytesToHex(salt), content: { messages: wire, answer, uses: normUses(o.uses ?? ['persona']) } };
}

const SUGGEST_ANSWER = JSON.stringify({
  names: [{ name: 'Harbor Light', ticker: 'HARB', why: 'Short and tied to the lighthouse.' }, { name: 'Beacon Fund', ticker: 'BCN', why: 'Says what the fees pay for.' }, { name: 'Keeper', ticker: 'KEEP', why: 'Easy to remember.' }],
  about: { text: 'A community token whose fees help fund a lighthouse museum.', why: 'Plain and promises nothing.' },
  picture: { text: 'A white lighthouse on dark water, drawn in thin lines.', why: 'Matches the name and reads well small.' },
  share: { percent: 5, why: 'A small share leaves most tokens with buyers.' },
  lock: { percent: 5, months: 12, why: 'Locking the whole share for a year shows long-term intent.' },
  fees: { text: 'Half to the museum wallet, half to the creator.', why: 'Buyers can see where fees go.' },
});
const ANOTHER_ANSWER = JSON.stringify({ name: 'Tidewatch', ticker: 'TIDE', why: 'Tied to the harbour and not taken by a big token.' });
const WARN = 'A 30% share without a matching lock lets the creator sell a large part at any time.';

/** An honest plan: suggest, ask for another name and use it, raise the share to 30% (warned, kept), check, lock. */
async function honest(o: { lockAnswer?: (p: Plan) => string; lockAt?: string; lockSystem?: string; mutate?: (p: Plan) => void } = {}) {
  t = 0;
  const sug = await receiptFor(suggestMessage(IDEA), SUGGEST_ANSWER);
  const s = parseSuggest(SUGGEST_ANSWER)!;
  const ano = await receiptFor(anotherMessage('name', IDEA, s.names.map((n) => n.v)), ANOTHER_ANSWER);
  const a = parseAnother('name', ANOTHER_ANSWER)!;
  const draft = { name: a.v, about: s.about!.v, picture: s.picture!.v, share: 30, lock: s.lock!.v, fees: s.fees!.v };
  const changed = changedMessage('share', 5, 30, planSentences(draft));
  const wrn = await receiptFor(changed, JSON.stringify({ warning: WARN }));
  const checkMsg = checkMessage(planSentences({ ...draft, promises: NOTHING_PROMISED, links: [] }));
  const ckAnswer = JSON.stringify({ points: [{ title: 'Large share, small lock', why: 'The creator could sell 25% of the supply at any time.', fix: 'Lock the whole share or lower it.', part: 'share' }], ok: '' });
  const ck = await receiptFor(checkMsg, ckAnswer);
  const plan: Plan = {
    v: 2, wallet: W, promises: NOTHING_PROMISED, links: ['https://harbor.example'], shareAt: [], lockAt: LOCK, check: ck.receiptHash,
    name: { chosen: a.v, ai: a.v, why: a.why, r: ano.receiptHash },
    about: { chosen: s.about!.v, ai: s.about!.v, why: s.about!.why, r: sug.receiptHash },
    picture: { chosen: 'A lighthouse drawn by a child.', ai: s.picture!.v, why: s.picture!.why, r: sug.receiptHash },
    share: { chosen: 30, ai: 5, why: s.share!.why, r: sug.receiptHash, warn: WARN, on: 30, wr: wrn.receiptHash },
    lock: { chosen: s.lock!.v, ai: s.lock!.v, why: s.lock!.why, r: sug.receiptHash },
    fees: { chosen: s.fees!.v, ai: s.fees!.v, why: s.fees!.why, r: sug.receiptHash },
  };
  o.mutate?.(plan);
  const lock = await receiptFor(lockMessage(plan), o.lockAnswer ? o.lockAnswer(plan) : JSON.stringify({ r0_readback: 2, plan }), { system: o.lockSystem });
  return { plan, lock, receipts: [sug, ano, wrn, ck], sug, ano, wrn, ck };
}

// ---------------------------------------------------------------- fuzz

/** Small seeded generator, so a failure prints a seed that repeats it. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 2 ** 32; };
}
type Path = (string | number)[];
function paths(x: unknown, at: Path = [], out: Path[] = []): Path[] {
  out.push(at);
  if (Array.isArray(x)) x.forEach((v, i) => paths(v, [...at, i], out));
  else if (x && typeof x === 'object') for (const k of Object.keys(x)) paths((x as any)[k], [...at, k], out);
  return out;
}
const get = (x: any, p: Path) => p.reduce((o, k) => o?.[k], x);
function set(x: any, p: Path, v: unknown) { if (!p.length) return v; const o = get(x, p.slice(0, -1)); o[p.at(-1)!] = v; return x; }
function del(x: any, p: Path) { const o = get(x, p.slice(0, -1)), k = p.at(-1)!; if (Array.isArray(o)) o.splice(k as number, 1); else delete o[k]; }

/** One random change: edit a string or number, swap in another value from the same card, drop, duplicate or swap. */
function mutate(card: unknown, r: () => number): unknown {
  const x = structuredClone(card) as any;
  const all = paths(x).filter((p) => p.length);
  const p = all[Math.floor(r() * all.length)];
  const v = get(x, p), pick = <T>(a: T[]) => a[Math.floor(r() * a.length)];
  const other = get(x, pick(all));
  switch (Math.floor(r() * 8)) {
    case 0: if (typeof v === 'string' && v.length) { const i = Math.floor(r() * v.length); const c = v[i]; const rep = /[0-9a-f]/.test(c) ? (c === '0' ? '1' : '0') : c === 'a' ? 'b' : 'a'; return set(x, p, v.slice(0, i) + rep + v.slice(i + 1)); } break;
    case 1: if (typeof v === 'string') return set(x, p, v.slice(0, Math.floor(r() * v.length))); break;
    case 2: if (typeof v === 'number') return set(x, p, pick([v + 1, v - 1, -v, 0, 1e9, String(v), null])); break;
    case 3: return set(x, p, structuredClone(other));
    case 4: del(x, p); return x;
    case 5: { const o = get(x, p.slice(0, -1)); if (Array.isArray(o)) { o.splice(p.at(-1) as number, 0, structuredClone(v)); return x; } break; }
    case 6: { const o = get(x, p.slice(0, -1)); if (Array.isArray(o) && o.length > 1) { const i = p.at(-1) as number, j = (i + 1) % o.length; [o[i], o[j]] = [o[j], o[i]]; return x; } break; }
    case 7: if (typeof v === 'string') return set(x, p, v + pick([' ', 'x', '0', '\u200b', '"}', '\n'])); break;
  }
  return set(x, p, pick([null, '', 0, true, [], {}, 'x']));
}

/** What the app does with a card (offline part plus every receipt's verdict); undefined when the card is refused. */
async function accepted(c: unknown) {
  if (cardError(c)) return undefined;
  const card = c as LaunchCard;
  let off: ReturnType<typeof checkCard>;
  try { off = checkCard(card); } catch (e) { throw new Error(`checkCard threw instead of refusing: ${(e as Error).message}`); }
  if (!off.opened) return undefined;
  for (const s of [card.lock, ...card.turns]) {
    const p = asShare(s);
    const v = shareVerdict(p, await verifyReceiptLocal(p.receipt as Receipt, cfg.receiptSigner, cfg.receiptPqKeyId, 't'), { id: 'shown', label: 'shown', status: 'pass', by: 't' }, cfg);
    if (v.verdict !== 'verified') return undefined;
  }
  return { opened: off.opened, signed: [card.lock, ...card.turns].map((s) => [s.receipt.receiptHash, s.receipt.core]) };
}

describe('SA-lcardfuzz', () => {
  it('a changed card is refused or shows exactly the honest card (3,000 random changes, 1 to 3 at a time)', async () => {
    const h = await honest();
    const card = makeCard(h.lock, h.receipts);
    const want = await accepted(card);
    expect(want).toBeDefined();
    let refused = 0, same = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const r = rng(seed);
      let m: unknown = card;
      for (let n = 1 + Math.floor(r() * 3); n > 0; n--) m = mutate(m, r);
      const got = await accepted(m);
      if (!got) { refused++; continue; }
      same++;
      try { expect(got).toEqual(want); } catch (e) { throw new Error(`seed ${seed}: a changed card was accepted with other content\n${JSON.stringify(m).slice(0, 400)}\n${(e as Error).message.slice(0, 1500)}`); }
    }
    expect(refused).toBeGreaterThan(2500);
    console.log(`SA-lcardfuzz: ${refused} refused, ${same} accepted with the honest content`);
  }, 600_000);

  it('a changed link is refused or decodes to a card that passes the same rule', async () => {
    const h = await honest();
    const card = makeCard(h.lock, h.receipts);
    const want = await accepted(card);
    const link = await encodeCard(card);
    const r = rng(77);
    const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    for (let n = 0; n < 400; n++) {
      const i = 5 + Math.floor(r() * (link.length - 5));
      const l = n % 4 === 0 ? link.slice(0, i) : link.slice(0, i) + abc[Math.floor(r() * 64)] + link.slice(i + 1);
      let c: LaunchCard;
      try { c = (await decodeCard(l)).card; } catch (e) { expect((e as Error).constructor.name).toBe('CardError'); continue; }
      const got = await accepted(c);
      if (got) expect(got).toEqual(want);
    }
  }, 600_000);

  it('takes r0\'s signature in its one form only (found by the fuzz: a cut last digit read as the same signature)', async () => {
    const h = await honest();
    const card = makeCard(h.lock, h.receipts);
    const sig = card.turns[0].receipt.r0.signature;
    for (const bad of [sig.slice(0, -1), sig + '0', sig.slice(0, -2), '0x' + '00' + sig.slice(2), sig.slice(0, 2) + ' ' + sig.slice(3)]) {
      const c = structuredClone(card); c.turns[0].receipt.r0.signature = bad;
      expect(cardError(c)).toBe('answer: malformed receipt');
    }
    const up = structuredClone(card); up.turns[0].receipt.r0.signature = '0x' + sig.slice(2).toUpperCase();
    expect(cardError(up)).toBeUndefined();
  });
});
