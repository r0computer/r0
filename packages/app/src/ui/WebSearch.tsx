// U-websearch: the notice while web search is on, and the record under an answer that used it.
import { Icon } from './icons.tsx';
import { askToOpen, visible } from '../lib/linkCheck.ts';
import type { Msg } from '../lib/chats.ts';
import { nCredits, providerName, type Config, type Model } from '../lib/api.ts';
import { pickable, type Verified } from '../lib/verify.ts';

const host = (u: string) => { try { return new URL(u).host; } catch { return u.slice(0, 60); } };

/** Above the message box while the next message will search. */
export function SearchNotice({ model, balance, onOff }: { model: Model; balance: number; onOff: () => void }) {
  const need = model.credits + (model.webSearch ?? 0);
  return (
    <div class="chip notice low search-on" role="status">
      <span><Icon name="search" size={14} /><span>
        Your next message can search the web (+{nCredits(model.webSearch ?? 0)}). Inside the enclave the model writes the search words from your chat; those words then leave it and go to a search company, Exa, without your account or network address. r0 does not see them. Leave it off if the words alone could give you away.
        {balance < need && <strong> This needs at least {need} credits; you have {balance}.</strong>}
      </span></span>
      <button class="link" onClick={onOff}>Turn off</button>
    </div>
  );
}

/** The current model has no web search: offer the same model at a provider that has it, or another model, once this
 *  browser has checked its enclave. */
export function SearchElsewhere({ cfg, to, same, v, busy, name, onSwitch, onClose }: { cfg: Config; to?: Model; same: boolean; v?: Verified; busy: boolean; name: string; onSwitch: () => void; onClose: () => void }) {
  const ok = !!to && pickable(v), where = to ? providerName(cfg, to.provider) : '';
  return (
    <div class="chip notice low search-else" role="status">
      <span><Icon name="search" size={14} /><span>
        {!to ? 'No model has web search right now.'
          : <>{same ? <>{name} has no web search at the provider in use. {where} runs the same model with web search</> : <>{name} has no web search. {to.name} at {where} has it</>} ({nCredits(to.credits)} a message, +{to.webSearch} with search).</>}
        {to && !ok && (busy ? ' Checking its enclave…' : ' Its enclave could not be verified, so it cannot be used now.')}
        {ok && v!.state === 'degraded' && ' Its enclave is partly verified; the badge says why.'}
      </span></span>
      <span>{ok && <button class="link" onClick={onSwitch}>{same ? `Use ${where}` : `Use ${to!.name}`}</button>}<button class="link" onClick={onClose}>Close</button></span>
    </div>
  );
}

export function SearchRecord({ m, live }: { m: Msg; live: boolean }) {
  const s = m.search;
  if (!s) return null;
  if (!s.queries.length) return live ? (m.content ? null : <div class="small muted search-rec" role="status">Searching the web if the model asks for it…</div>)
    : m.error || m.stopped ? null : <div class="small muted search-rec">The model answered without searching the web. The credits for the search come back shortly.</div>;
  return (
    <div class="small search-rec">
      <div class="muted">These words left the enclave for the web search:</div>
      <ul class="search-q">{s.queries.map((q) => <li><Icon name="search" size={12} /><span>
        {q.sent !== undefined ? (q.sent.trim() ? <q>{visible(q.sent)}</q> : 'nothing: the filter removed every word') : <><q>{visible(q.asked)}</q> <span class="muted">(the provider did not report what its filter removed)</span></>}
        {q.sent !== undefined && q.sent !== q.asked && <span class="muted"> The filter for personal data shortened it first.</span>}
        {q.cut && <strong> The words were longer; the rest is not shown here.</strong>}
        {!q.ok && <span class="muted"> This search failed, so its words may not have been sent.</span>}
      </span></li>)}</ul>
      {!!s.more && <div><strong>{s.more} more search{s.more === 1 ? '' : 'es'} ran whose words are not listed here.</strong></div>}
      {s.queries.every((q) => !q.ok) && !live && <div class="muted">If the provider did not count a search, the credits for it come back within a few minutes.</div>}
      {s.sources.length > 0 && <details class="search-src"><summary>{s.sources.length} source{s.sources.length === 1 ? '' : 's'}</summary>
        <ul>{s.sources.map((x) => <li><button class="link" onClick={() => askToOpen(x.url)}>{visible(x.title || host(x.url))}</button> <span class="muted mono">{host(x.url)}</span></li>)}</ul></details>}
    </div>
  );
}
