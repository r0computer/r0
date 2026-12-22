// Shielded mode (S1), on the device: before a message goes to a provider that reads the text, personal data is swapped
// for placeholders ("[EMAIL_1]", "[PERSON_2]"), and the placeholders in the answer are swapped back on the device.
// The provider sees the placeholders only. The map from placeholder to value stays with the chat on this device.
//
// What it finds: everything the prompt guard finds (keys, seed phrases, cards, emails, phones, IBAN, SSN, wallet
// addresses, public IPs), plus names after a cue ("my name is", "Dear", "Dr."), companies with a legal suffix
// ("Acme GmbH") or after "I work at", street addresses, postcodes next to a city, and every term the user asked to hide.
// It does NOT catch everything: a name without a cue, a rare address format, a detail that identifies someone in
// context. The preview lets the user hide more or unhide a word before sending.
import { scan, type GuardKind } from './promptGuard';

export type ShieldKind = GuardKind | 'name' | 'company' | 'address' | 'custom';
export interface Span { kind: ShieldKind; start: number; end: number; text: string }

const TAG: Record<ShieldKind, string> = {
  seed: 'SECRET', privateKey: 'SECRET', apiKey: 'SECRET', password: 'SECRET', card: 'CARD', email: 'EMAIL', phone: 'PHONE',
  iban: 'IBAN', ssn: 'ID_NUMBER', wallet: 'WALLET', ip: 'IP', name: 'PERSON', company: 'COMPANY', address: 'ADDRESS', custom: 'HIDDEN',
};
const TAGS = [...new Set(Object.values(TAG))].join('|');
const TOKEN = new RegExp(`\\[(${TAGS})_(\\d{1,4})\\]`, 'g');

export const KIND_WORD: Record<ShieldKind, string> = {
  seed: 'recovery phrase', privateKey: 'private key', apiKey: 'API key', password: 'password', card: 'card number', email: 'email',
  phone: 'phone number', iban: 'IBAN', ssn: 'ID number', wallet: 'wallet address', ip: 'IP address', name: 'name', company: 'company',
  address: 'address', custom: 'hidden word',
};

// A capitalised word that is a name part (not "I", not a sentence word that happens to start a line).
const CAP = String.raw`\p{Lu}[\p{Ll}'’-]{1,30}`;
const NAME = String.raw`${CAP}(?:[ ](?:(?:van|von|de|der|den|da|di|du|le|la|al|bin|ibn)[ ])?${CAP}){0,3}`;
const NOT_NAMES = new Set(['I', 'The', 'A', 'An', 'This', 'That', 'It', 'We', 'You', 'He', 'She', 'They', 'Here', 'There', 'Not', 'Just', 'So', 'Very',
  'Happy', 'Sorry', 'Glad', 'Fine', 'Good', 'Going', 'Looking', 'Trying', 'Working', 'Writing', 'Using', 'Sure', 'All', 'Team', 'Sir', 'Madam', 'Everyone', 'Friends']);
const NAME_CUES: RegExp[] = [
  new RegExp(String.raw`\b(?:[Mm]y name is|[Mm]y name's|[Cc]all me|[Tt]his is|[Nn]ame\s*:|[Ss]igned\s*:?)\s+(${NAME})`, 'gu'),
  new RegExp(String.raw`\b(?:I am|I'm|I’m)\s+(${NAME})(?=[,.!;\n]|\s+(?:and|from|at|of|here)\b)`, 'gu'),
  new RegExp(String.raw`\b(?:Dear|Hi|Hello|Hey|Thanks|Thank you|Cheers),?\s+(${NAME})(?=[,.!:\n])`, 'gu'),
  new RegExp(String.raw`\b(?:Mr|Mrs|Ms|Mx|Dr|Prof|Sr|Sra|Herr|Frau|Mme|M)\.?\s+(${NAME})`, 'gu'),
  new RegExp(String.raw`\b(?:[Mm]y|[Oo]ur|[Hh]is|[Hh]er|[Tt]heir)\s+(?:wife|husband|partner|son|daughter|mother|mom|mum|father|dad|brother|sister|friend|boss|manager|colleague|client|patient|doctor|lawyer|landlord|tenant|neighbou?r)(?:,)?\s+(${NAME})`, 'gu'),
  new RegExp(String.raw`(?:^|\n)\s*(?:Best|Kind|Warm)?\s*(?:[Rr]egards|[Ss]incerely|[Tt]hanks|[Cc]heers|[Bb]est),?\s*\n\s*(${NAME})\s*(?:$|\n)`, 'gu'),
];
const SUFFIX = String.raw`(?:Inc|Ltd|LLC|LLP|PLC|GmbH|AG|SA|SAS|SARL|BV|NV|Oy|AB|AS|ApS|Srl|SpA|SL|KK|Pty|Corp|Corporation|Co|Company|Holdings|Group|Labs|Technologies)\b\.?`;
const COMPANY = [
  new RegExp(String.raw`\b((?:${CAP}|[A-Z0-9]{2,12})(?:[ &](?:${CAP}|[A-Z0-9]{2,12})){0,3},?\s${SUFFIX})`, 'gu'),
  new RegExp(String.raw`\b(?:I work (?:at|for)|we work (?:at|for)|employed (?:at|by)|my company,?|our company,?|my employer,?|our startup,?|my startup,?)\s+((?:${CAP}|[A-Z0-9]{2,12})(?:[ ](?:${CAP}|[A-Z0-9]{2,12})){0,2})`, 'gu'),
];
const STREET = String.raw`(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Way|Court|Ct|Place|Pl|Square|Sq|Terrace|Close|Crescent|Parkway|Highway|Hwy)\.?`;
const ADDRESS = [
  // 221B Baker Street, 1600 Pennsylvania Avenue NW, Apt 4
  new RegExp(String.raw`\b\d{1,5}[A-Za-z]?\s+(?:${CAP}\s){1,3}${STREET}(?:\s(?:NE|NW|SE|SW|N|S|E|W)\b)?(?:,?\s(?:Apt|Apartment|Suite|Unit|Flat)\.?\s?[0-9A-Za-z-]{1,6})?`, 'gu'),
  // Hauptstrasse 12, Keizersgracht 123, Rue de Rivoli 5 / 5 rue de Rivoli, Via Roma 10, Calle Mayor 3
  new RegExp(String.raw`\b(?:\p{Lu}[\p{Ll}]{2,30}(?:straße|strasse|str\.|weg|gasse|platz|allee|gracht|straat|laan|plein|vej|gatan|gata|veien|katu|tie)|(?:Rue|Avenue|Boulevard|Via|Viale|Piazza|Calle|Avenida|Rua|Plaza|Paseo)(?:\s(?:de|del|da|do|des|du|la|le|di|della))*\s${CAP})\s\d{1,5}[a-zA-Z]?\b`, 'gu'),
  new RegExp(String.raw`\b\d{1,5},?\s(?:rue|avenue|boulevard|chemin|place|allée|impasse)\s(?:(?:de|du|des|la|le|l')\s?)*${CAP}`, 'gu'),
  // UK postcode, US ZIP after a state code, 4-5 digit postcode before a city
  /\b[A-Z]{1,2}\d[A-Z\d]?\s\d[A-Z]{2}\b/g,
  /\b(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\s\d{5}(?:-\d{4})?\b/g,
  new RegExp(String.raw`(?<![\d.,-])(?!(?:19|20)\d\d\b)\d{4,5}\s${CAP}(?![\d])`, 'gu'), // not a year: "in 2024 Paris"
];

function escapeRe(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function cueSpans(text: string, res: RegExp[], kind: ShieldKind): Span[] {
  const out: Span[] = [];
  for (const re of res) for (const m of text.matchAll(re)) {
    const value = (m[1] ?? m[0]).trim();
    const at = m.index + m[0].indexOf(value);
    if (kind === 'name') {
      const words = value.split(' ');
      while (words.length && NOT_NAMES.has(words[words.length - 1])) words.pop();
      if (!words.length || NOT_NAMES.has(words[0])) continue;
      const v = words.join(' ');
      out.push({ kind, start: at, end: at + v.length, text: v });
    } else out.push({ kind, start: at, end: at + value.length, text: value });
  }
  return out;
}

export interface FindOptions {
  /** words or phrases the user always wants hidden (names, company, project), from the vault */
  hide?: string[];
  /** words the user tapped to show (never hidden in this message) */
  show?: string[];
  /** values already hidden earlier in this chat: hidden again wherever they appear */
  known?: { kind: ShieldKind; value: string }[];
}

/** Personal data in `text`, sorted, without overlaps (on overlap the longer span wins). */
export function findPersonal(text: string, opts: FindOptions = {}): Span[] {
  const found: Span[] = scan(text).map((f) => ({ kind: f.kind, start: f.start, end: f.end, text: text.slice(f.start, f.end) }));
  found.push(...cueSpans(text, NAME_CUES, 'name'), ...cueSpans(text, COMPANY, 'company'), ...cueSpans(text, ADDRESS, 'address'));
  const literal = (list: { kind: ShieldKind; value: string }[]) => {
    for (const { kind, value: term } of list) {
      const t = term.trim();
      if (t.length < 2) continue;
      const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(t)}(?![\\p{L}\\p{N}_])`, 'giu');
      for (const m of text.matchAll(re)) found.push({ kind, start: m.index, end: m.index + m[0].length, text: m[0] });
    }
  };
  // a name or company found once is hidden wherever else it appears in the message ("Maria Lopez ... Maria Lopez")
  const cued = found.filter((f) => f.kind === 'name' || f.kind === 'company').map((f) => ({ kind: f.kind, value: f.text }));
  literal([...(opts.known ?? []).filter((k) => k.kind !== 'seed' && k.kind !== 'privateKey'), ...cued]);
  literal((opts.hide ?? []).map((t) => ({ kind: 'custom' as const, value: t })));
  const show = new Set((opts.show ?? []).map((s) => s.trim().toLowerCase()));
  // placeholders already in the text are never hidden again
  for (const m of text.matchAll(TOKEN)) found.push({ kind: 'custom', start: m.index, end: m.index + m[0].length, text: '\u0000' });
  found.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const out: Span[] = [];
  for (const f of found) {
    const prev = out[out.length - 1];
    if (prev && f.start < prev.end) {
      const longer = f.end - f.start > prev.end - prev.start ? f : prev;
      // a placeholder already in the text: the longer one wins, as before. Two finds: merge them, so no part of
      // either stays in the clear ("Ann Lee" + "Lee Park" hides "Ann Lee Park", not "Ann " + a placeholder)
      if (f.text === '\u0000' || prev.text === '\u0000') out[out.length - 1] = longer;
      else if (f.end > prev.end) out[out.length - 1] = { kind: longer.kind, start: prev.start, end: f.end, text: text.slice(prev.start, f.end) };
      continue;
    }
    out.push(f);
  }
  return out.filter((s) => s.text !== '\u0000' && !show.has(s.text.toLowerCase()));
}

/** Placeholder <-> value for one chat. Kept on the device (in the vault with the chat), never sent. */
export interface ShieldMap { entries: { token: string; kind: ShieldKind; value: string }[] }

export function emptyMap(): ShieldMap { return { entries: [] }; }

function norm(v: string): string { return v.replace(/\s+/g, ' ').trim().toLowerCase(); }

/** The text the provider will see, and the map grown with any new values. Same value, same placeholder. */
export function shield(text: string, spans: Span[], map: ShieldMap): { text: string; map: ShieldMap } {
  const entries = [...map.entries];
  const inText = new Set([...text.matchAll(TOKEN)].map((m) => m[0]));
  const taken = (t: string) => inText.has(t) || entries.some((x) => x.token === t);
  let out = '', at = 0;
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    if (s.start < at) continue;
    let e = entries.find((x) => norm(x.value) === norm(s.text));
    if (!e) {
      const tag = TAG[s.kind];
      let n = entries.filter((x) => x.token.startsWith(`[${tag}_`)).length + 1;
      // the user's own text already says "[EMAIL_1]", or an earlier message skipped a number for that reason:
      // never hand out a placeholder twice
      while (taken(`[${tag}_${n}]`)) n++;
      e = { token: `[${tag}_${n}]`, kind: s.kind, value: s.text };
      entries.push(e);
    }
    out += text.slice(at, s.start) + e.token;
    at = s.end;
  }
  return { text: out + text.slice(at), map: { entries } };
}

/** Put the values back into an answer. Placeholders this chat did not hand out stay as they are. */
export function unshield(text: string, map: ShieldMap): string {
  if (!map.entries.length) return text;
  const byToken = new Map(map.entries.map((e) => [e.token, e.value]));
  return text.replace(TOKEN, (t) => byToken.get(t) ?? t);
}

/**
 * For a streamed answer: feed each piece, get back the text that is safe to show. A placeholder cut in half
 * ("[EMA" then "IL_1]") is held back until it is complete; `end()` returns what is left.
 */
export function unshieldStream(map: ShieldMap): { push(piece: string): string; end(): string } {
  let held = '';
  const maxTok = 16; // "[ID_NUMBER_9999]"
  return {
    push(piece: string) {
      held += piece;
      const open = held.lastIndexOf('[');
      let cut = held.length;
      if (open >= 0 && held.length - open <= maxTok && !held.slice(open).includes(']') && new RegExp(`^\\[(?:[A-Z_]*|(?:${TAGS})_\\d*)$`).test(held.slice(open))) cut = open;
      const ready = held.slice(0, cut);
      held = held.slice(cut);
      return unshield(ready, map);
    },
    end() { const r = unshield(held, map); held = ''; return r; },
  };
}

/** Kinds that suggest a Verified model is the better choice (the provider would read the rest of the message). */
const SENSITIVE_WORDS = /\b(?:diagnos\w*|symptom\w*|prescri\w*|medication|therapy|therapist|depress\w*|anxiety|suicid\w*|pregnan\w*|HIV|cancer|lawsuit|lawyer|attorney|divorce|custody|arrest\w*|criminal|immigration|visa status|asylum|salary|tax return|debt|bankrupt\w*|password|passport|social security|medical record|blood test|sexual\w*|abortion)\b/i;
const SECRET_KINDS = new Set<ShieldKind>(['seed', 'privateKey', 'apiKey', 'password']);

/** True when the message looks sensitive enough to suggest a Verified model instead. */
export function looksSensitive(text: string, spans: Span[]): boolean {
  return spans.some((s) => SECRET_KINDS.has(s.kind)) || SENSITIVE_WORDS.test(text);
}

/** "2 names, an email and an address" for the preview line. */
export function summary(spans: Span[]): string {
  const counts = new Map<ShieldKind, number>();
  for (const s of spans) counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
  const parts = [...counts].map(([k, n]) => (n > 1 ? `${n} ${KIND_WORD[k]}${KIND_WORD[k].endsWith('s') ? 'es' : 's'}` : `${/^[aeiouAEIOU]/.test(KIND_WORD[k]) ? 'an' : 'a'} ${KIND_WORD[k]}`));
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? 'nothing';
}
