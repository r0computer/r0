// S1c: "what the provider will see" before a message goes to a Shielded model. Everything here runs on the device.
import { CODE_FIELD } from '../lib/typing.ts';
// Each found item is a button: tap to show it to the provider, tap again to hide it. Words can be hidden by hand,
// in this chat or always (the "always hide" list in the vault). A message that looks sensitive gets a plain offer to
// use a Verified model instead.
import { useEffect, useState } from 'preact/hooks';
import { findPersonal, shield, looksSensitive, summary, KIND_WORD, writtenInSmall, writtenInCapitals, SMALL_LETTERS_LINE, CAPITALS_LINE, type Span } from '../lib/shield.ts';
import { MISSES_LINE, SHIELDED_LINE, MAX_HIDE, cleanTerm, hideList, setHideList, alwaysPreview, setAlwaysPreview, type ChatShield } from '../lib/shieldTurn.ts';
import { Icon } from './icons.tsx';
import { invite, setInvite, removeInvite, looksLikeCode, ticketCount } from '../lib/shieldTickets.ts';
import { trialOpen, trialCount } from '../lib/shieldTrial.ts';
import type { Config } from '../lib/api.ts';
import { untilUtcMidnight, withLocalReset } from '../lib/utcReset.ts';
import { policyFor, policyAccepted } from '../lib/shieldPolicy.ts';

const norm = (t: string) => t.replace(/\s+/g, ' ').trim().toLowerCase();
// REVIEW-C: the small-letters line is said once on this device
const SMALL_SEEN = 'r0-sh-small-seen';
const smallSeen = () => { try { return localStorage.getItem(SMALL_SEEN) === '1'; } catch { return false; } };

/** The draft as the provider gets it: found items and their placeholders, with which are hidden now. */
export function preview(text: string, map: ChatShield, always: string[]) {
  const hide = [...always, ...(map.hide ?? [])];
  const known = map.entries.map((e) => ({ kind: e.kind, value: e.value }));
  const all = findPersonal(text, { hide, known }); // what could be hidden, also the items shown on purpose
  const shown = new Set((map.show ?? []).map(norm));
  const on = all.filter((s) => !shown.has(norm(s.text)));
  const r = shield(text, on, map);
  const token = (s: Span) => r.map.entries.find((e) => norm(e.value) === norm(s.text))?.token ?? '';
  return { all, on, text: r.text, token, sensitive: looksSensitive(text, all) };
}

export function ShieldPanel({ text, model, docText, persona, map, always, modelName, canVerified, incognito, onChange, onAlways, onSend, onEdit, onVerified }: {
  text: string; /** S1-terms: the Shielded model, for its maker's usage policy */ model?: { id: string; family?: string }; /** text of attached documents (also swapped) */ docText?: string; /** the chat's persona or folder instructions (also sent, swapped) */ persona?: string; map: ChatShield; always: string[]; modelName: string; canVerified: boolean; incognito: boolean;
  onChange: (m: ChatShield) => void; onAlways: (term: string) => void; onSend: () => void; onEdit: () => void; onVerified: () => void;
}) {
  const p = preview(text, map, always);
  const policy = model ? policyFor(model) : undefined, ask = !!policy && !policyAccepted();
  const inDocs = docText ? preview(docText, map, always).on.length : 0;
  const [word, setWord] = useState('');
  const [keep, setKeep] = useState(false);
  const capitals = writtenInCapitals(text), small = capitals || writtenInSmall(text);
  const [saySmall] = useState(() => small && !smallSeen()); // decided when the preview opens, so it stays while open
  useEffect(() => { if (saySmall) try { localStorage.setItem(SMALL_SEEN, '1'); } catch { /* private mode: said again next time */ } }, [saySmall]);
  const shownSet = new Set((map.show ?? []).map(norm));
  const toggle = (s: Span) => {
    const k = norm(s.text);
    const show = shownSet.has(k) ? (map.show ?? []).filter((x) => norm(x) !== k) : [...(map.show ?? []), s.text];
    onChange({ ...map, show });
  };
  const hideWord = (w: string) => onChange({ ...map, hide: [...(map.hide ?? []).filter((x) => norm(x) !== norm(w)), w], show: (map.show ?? []).filter((x) => norm(x) !== norm(w)) });
  const addWord = (e: Event) => {
    e.preventDefault();
    const w = word.replace(/\s+/g, ' ').trim();
    if (w.length < 2) return;
    if (keep) onAlways(w);
    hideWord(w);
    setWord('');
  };
  // REVIEW-C, REVIEW-E: every word is a button that hides it (in this chat), underlined where a name is easier to miss.
  // A long text stays plain: thousands of buttons slow a phone down, and "Hide another word" below does the same.
  const tappable = text.length <= 6000;
  const plain = (t: string, key: number) => !tappable ? <span key={key}>{t}</span>
    : <span key={key}>{t.split(/(\p{L}[\p{L}\p{N}'’-]*)/u).map((piece, j) => j % 2 === 0 ? piece
        : piece.length < 2 ? piece
        : <button key={j} type="button" class={small ? 'sh-word' : 'sh-word calm'} aria-label={`Hide "${piece}"`} title="Tap to hide this word" onClick={() => hideWord(piece)}>{piece}</button>)}</span>;
  // the draft with each found item as a button
  const parts: (string | Span)[] = [];
  let at = 0;
  for (const s of p.all) { parts.push(text.slice(at, s.start), s); at = s.end; }
  parts.push(text.slice(at));
  return (
    <div class="shield-panel" role="region" aria-labelledby="sh-h" id="shield-preview">
      <p class="guard-h" id="sh-h"><Icon name="incognito" size={14} />What {modelName} will see</p>
      <p class="small muted">{SHIELDED_LINE} Tap a hidden item to show it{tappable ? ', or any word to hide it' : ''}. Hidden items go as placeholders and come back into the answer on this device.</p>
      {saySmall && <p class="small sh-small" role="note">{capitals ? CAPITALS_LINE : SMALL_LETTERS_LINE}</p>}
      {p.sensitive && (
        <div class="sh-sensitive" role="alert">
          <p>This looks sensitive. The provider of a Shielded model reads the text. A Verified model runs in verified hardware, where neither r0 nor the provider can read it.</p>
          {canVerified && <button class="btn" onClick={onVerified}>Use a Verified model</button>}
        </div>
      )}
      <div class="sh-text" aria-label="Your message as the provider will see it">
        {parts.map((x, i) => typeof x === 'string' ? plain(x, i) : (() => {
          const hidden = !shownSet.has(norm(x.text));
          // REVIEW-B: a capitalised word that may be a name is hidden too, marked "maybe a name": one tap leaves it in
          const what = x.maybe ? 'maybe a name' : KIND_WORD[x.kind];
          return <button key={i} type="button" class={`sh-item ${hidden ? 'hid' : 'shown'}${x.maybe ? ' maybe' : ''}`} aria-pressed={hidden}
            aria-label={hidden ? `${what} "${x.text}" is hidden as ${p.token(x)}. ${x.maybe ? 'Leave it in' : 'Show it to the provider'}` : `${what} "${x.text}" will be shown. Hide it`}
            title={hidden ? `${x.text}: hidden${x.maybe ? ' (maybe a name)' : ''}. Tap to ${x.maybe ? 'leave it in' : 'show'}` : 'Shown to the provider. Tap to hide'} onClick={() => toggle(x)}>{hidden ? p.token(x) : x.text}{hidden && x.maybe && <span class="sh-maybe" aria-hidden="true"> maybe a name</span>}</button>;
        })())}
      </div>
      {persona && <p class="small sh-persona">Your instructions for this chat go too: <span class="muted">{preview(persona, map, always).text}</span></p>}
      <p class="small muted">Memory notes are never sent to Shielded models.</p>
      <p class="small" role="status">{p.on.length ? `Hidden: ${summary(p.on)}.` : 'Nothing found to hide.'}{inDocs ? ` In the attached documents: ${inDocs} more item${inDocs === 1 ? '' : 's'} hidden.` : ''}</p>
      <form class="sh-add" onSubmit={addWord}>
        <label class="sr-only" for="sh-word">Hide another word</label>
        <input id="sh-word" type="text" value={word} maxLength={100} placeholder="Hide another word or name" autocomplete="off" spellcheck={false} onInput={(e) => setWord((e.target as HTMLInputElement).value)} />
        <label class="small"><input type="checkbox" checked={keep} onChange={(e) => setKeep((e.target as HTMLInputElement).checked)} /> Always</label>
        <button class="btn ghost" type="submit" disabled={word.trim().length < 2}>Hide</button>
      </form>
      <p class="small muted">{MISSES_LINE} The list of placeholders stays {incognito ? 'in this tab only' : 'with this chat in your encrypted vault'}.</p>
      {ask && <p class="small sh-policy" id="sh-policy">Each Shielded model's maker sets rules for its use. By sending, you agree to follow them: <a href={policy!.url} target="_blank" rel="noopener noreferrer">{policy!.label}</a>. Asked once on this device.</p>}
      <div class="guard-actions">
        <button class="btn" onClick={onSend} aria-describedby={ask ? 'sh-policy' : undefined}>{ask ? 'Accept and send' : 'Send as shown'}</button>
        <button class="btn ghost" onClick={onEdit}>Edit</button>
      </div>
    </div>
  );
}

/** Settings: the words every Shielded message hides (own name, company, project). Kept in the encrypted vault. */
/** APP-look: Settings shows 'Show what the provider will see' as its own row, so its page leaves it out (preview={false}). */
export function ShieldHide({ preview = true }: { preview?: boolean } = {}) {
  const [list, setList] = useState<string[]>();
  const [word, setWord] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => { void hideList().then(setList).catch(() => setList([])); }, []);
  const save = (l: string[]) => setHideList(l).then((x) => { setList(x); setErr(''); }).catch(() => setErr('Not saved on this device.'));
  const add = (e: Event) => { e.preventDefault(); const w = cleanTerm(word); if (w.length < 2) return; void save([...(list ?? []), w]); setWord(''); };
  return (
    <section class="sh-hide" aria-labelledby="sh-hide-h">
      <h3 id="sh-hide-h">Always hide from Shielded models</h3>
      <p class="small muted">Names, a company or a project that should never reach a provider that reads the text. They are swapped for placeholders before every Shielded message, on this device. Verified models do not need this list.</p>
      {list && list.length > 0 && <ul class="sh-hide-list">{list.map((t) => <li key={t}><span>{t}</span><button type="button" class="act" aria-label={`Stop hiding ${t}`} onClick={() => void save(list.filter((x) => x !== t))}><Icon name="close" size={12} /></button></li>)}</ul>}
      {list && !list.length && <p class="small muted">Nothing yet.</p>}
      <form class="sh-add" onSubmit={add}>
        <label class="sr-only" for="sh-hide-word">Word or name to always hide</label>
        <input id="sh-hide-word" type="text" value={word} maxLength={100} placeholder="Name, company or project" autocomplete="off" spellcheck={false} onInput={(e) => setWord((e.target as HTMLInputElement).value)} />
        <button class="btn ghost" type="submit" disabled={cleanTerm(word).length < 2 || (list?.length ?? 0) >= MAX_HIDE}>Add</button>
      </form>
      {err && <p class="small err" role="alert">{err}</p>}
      {preview && <PreviewSetting />}
    </section>
  );
}

/** S1-ux: "Always show before sending". Off: the preview opens for the first Shielded message of a chat and whenever
 *  something new or sensitive is found; other messages go at once with one line saying what was hidden. */
export function PreviewSetting() {
  const [on, setOn] = useState(alwaysPreview());
  return (
    <label class="small sh-always-preview"><input type="checkbox" checked={on} onChange={(e) => { const v = (e.target as HTMLInputElement).checked; setAlwaysPreview(v); setOn(v); }} /> Always show what the provider will see before sending. When off, it is shown for the first Shielded message of a chat and whenever something new or sensitive is found.</label>
  );
}

/** Settings (S1d part 2): the invite code for Shielded models. Kept in the encrypted vault, never synced. The tickets it
 *  brings are blind-signed, so r0 cannot tell which code a message came from. */
export function ShieldInvite({ cfg }: { cfg: Config }) {
  const [state, setState] = useState<{ has: boolean; n: number }>();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();
  const [trial, setTrial] = useState<number>();
  const load = () => Promise.all([invite(), ticketCount(cfg)]).then(([s, n]) => setState({ has: !!s, n })).catch(() => setState({ has: false, n: 0 }));
  useEffect(() => { if (trialOpen(cfg)) void trialCount(cfg).then(setTrial).catch(() => {}); }, [cfg.shielded?.trial?.key]);
  useEffect(() => { void load(); }, [cfg.shielded?.ticketKey]);
  const save = async (e: Event) => {
    e.preventDefault(); if (busy) return;
    setBusy(true); setMsg(undefined);
    try { const n = await setInvite(cfg, code); setCode(''); setMsg({ ok: true, text: n ? `Invite code saved. ${n} tickets on this device.` : withLocalReset('Invite code saved. It has no tickets left today; more from midnight UTC.') }); }
    catch (er: any) { setMsg({ ok: false, text: String(er?.message ?? er) }); }
    finally { setBusy(false); void load(); }
  };
  const remove = async () => { await removeInvite().catch(() => {}); setMsg({ ok: true, text: 'Invite code removed from this device.' }); void load(); };
  return (
    <section class="sh-invite" aria-labelledby="sh-inv-h">
      <h3 id="sh-inv-h">Shielded invite</h3>
      <p class="small muted">{trialOpen(cfg) ? 'With an invite code, every Shielded model is open and answers are full length.' : 'Shielded models are invite-only.'} Each message spends one ticket besides its credits. Tickets are signed blind, so r0 cannot tell which invite a message came from. The code stays on this device, encrypted.</p>
      {state?.has
        ? <p class="small"><span class="sh-inv-n">{state.n} {state.n === 1 ? 'ticket' : 'tickets'}</span> on this device. <button type="button" class="btn ghost" onClick={() => void remove()}>Remove invite code</button></p>
        : <form class="sh-add" onSubmit={save}>
            <label class="sr-only" for="sh-inv-code">Invite code</label>
            <input id="sh-inv-code" type="text" {...CODE_FIELD} enterkeyhint="done" value={code} maxLength={80} placeholder="r0i-XXXX-XXXX-..." onInput={(e) => setCode((e.target as HTMLInputElement).value)} />
            <button class="btn ghost" type="submit" disabled={busy || !looksLikeCode(code)}>{busy ? 'Checking...' : 'Save'}</button>
          </form>}
      {trial !== undefined && !state?.has && <p class="small sh-trial-n">Free trial: {trial} free Shielded message{trial === 1 ? '' : 's'} left on this device today, on models marked "Free trial", with short answers. {cfg.shielded?.trial?.perDay ?? 5} a day, from 00:00 UTC ({untilUtcMidnight()}). No invite or payment needed.</p>}
      {msg && <p class={`small ${msg.ok ? 'muted' : 'err'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}
    </section>
  );
}
