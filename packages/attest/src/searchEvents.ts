// U-websearch: the provider's router reports each web search inside the sealed answer text, as marker lines
// (<tinfoil-event>{json}</tinfoil-event>). They are taken out of the text here and turned into a record of what was
// searched, so the user sees the exact words that left the enclave. Everything in them is untrusted text.
export interface SearchQuery { /** the words the model asked for */ asked: string; /** the words that were sent to the search company, when the provider's filter reported them */ sent?: string; /** false: the search failed or was not sent */ ok: boolean; /** the words were longer than what is kept here */ cut?: boolean }
export interface SearchUse { queries: SearchQuery[]; /** searches beyond those listed */ more?: number; sources: { url: string; title: string }[] }

const OPEN = '<tinfoil-event>', CLOSE = '</tinfoil-event>';
const MAX_MARKER = 200_000, MAX_QUERIES = 50, MAX_WORDS = 10_000, MAX_ALL = 100_000, MAX_SOURCES = 30;
const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');

export class SearchReader {
  private buf = '';
  private eat = false; // a marker just ended: its line break may come with the next piece
  private done = new Map<string, SearchQuery>();
  private src = new Map<string, string>();
  private more = new Set<string>();
  private words = 0;

  /** Text to show for this piece; a marker (also one cut across pieces) is held back and read. */
  push(piece: string, end = false): string {
    if (this.eat && piece) { piece = piece.replace(/^\n/, ''); this.eat = false; }
    this.buf += piece;
    let out = '';
    for (;;) {
      const i = this.buf.indexOf(OPEN);
      if (i < 0) {
        // keep a possible beginning of a marker at the very end
        let k = end ? 0 : Math.min(OPEN.length, this.buf.length);
        while (k > 0 && !('\n' + OPEN).startsWith(this.buf.slice(-k)) && !OPEN.startsWith(this.buf.slice(-k))) k--;
        out += this.buf.slice(0, this.buf.length - k); this.buf = this.buf.slice(this.buf.length - k);
        return out;
      }
      const j = this.buf.indexOf(CLOSE, i);
      if (j < 0) {
        if (!end && this.buf.length - i < MAX_MARKER) { out += this.buf.slice(0, i).replace(/\n$/, ''); this.buf = (this.buf[i - 1] === '\n' ? '\n' : '') + this.buf.slice(i); return out; }
        out += this.buf; this.buf = ''; return out; // never closed: ordinary text after all
      }
      out += this.buf.slice(0, i).replace(/\n$/, '');
      this.read(this.buf.slice(i + OPEN.length, j));
      this.buf = this.buf.slice(j + CLOSE.length);
      this.eat = !this.buf; this.buf = this.buf.replace(/^\n/, '');
    }
  }
  private read(json: string) {
    let e: any; try { e = JSON.parse(json); } catch { return; }
    if (e?.type !== 'tinfoil.web_search_call') return;
    for (const s of Array.isArray(e.sources) ? e.sources : []) this.source(s?.url, s?.title);
    if (e.action?.type !== 'search' || e.status === 'in_progress') return;
    const id = str(e.item_id, 100) || `#${this.done.size + this.more.size}`;
    // The record must be whole or say that it is not: a page the model read can ask for a long query, or for many.
    if (this.done.size >= MAX_QUERIES && !this.done.has(id)) { if (this.more.size < 10_000) this.more.add(id); return; }
    const sent = e.pii?.redacted_query, room = Math.min(MAX_WORDS, Math.max(400, MAX_ALL - this.words));
    const q: SearchQuery = { asked: str(e.action.query, room), ...(typeof sent === 'string' ? { sent: str(sent, room) } : {}), ok: e.status === 'completed', ...(String(sent ?? e.action.query ?? '').length > room ? { cut: true } : {}) };
    this.words += q.asked.length + (q.sent?.length ?? 0);
    this.done.set(id, q);
  }
  /** A cited page, from a marker or from the answer's annotations. */
  source(url: unknown, title: unknown) {
    const u = str(url, 2000);
    if (!/^https?:\/\/[^\s]+$/i.test(u) || (this.src.size >= MAX_SOURCES && !this.src.has(u))) return;
    if (!this.src.get(u)) this.src.set(u, str(title, 200).replace(/\s+/g, ' ').trim());
  }
  annotations(list: unknown) { for (const a of Array.isArray(list) ? list : []) if (a?.type === 'url_citation') this.source(a.url_citation?.url, a.url_citation?.title); }
  use(): SearchUse { return { queries: [...this.done.values()], ...(this.more.size ? { more: this.more.size } : {}), sources: [...this.src].map(([url, title]) => ({ url, title })) }; }
}

/** The request fields: the provider's filters are asked for by name, and the model may not open pages. An opened
 *  address could carry words of the chat to whoever runs that site; search results come from the search index only. */
export const SEARCH_FIELDS = {
  web_search_options: { search_context_size: 'medium', external_web_access: false },
  pii_check_options: { enabled: true },
  prompt_injection_check_options: { enabled: true },
};
