// APP-look (app-look/screens2): the rows of Settings, Credits and the other sheets behind the chat.
import { Icon } from './icons.tsx';

/** A row of a settings list (app-look/screens2): the name, its value in grey and a chevron; a switch row turns with a
 *  tap on the switch and opens its page with a tap on the name. */
export interface SRow { id: string; name: string; value?: string; sw?: { on: boolean; set: (v: boolean) => unknown }; page?: () => any; act?: () => void }

export function Switch({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (v: boolean) => void; disabled?: boolean }) {
  return <button type="button" role="switch" class={`sw${on ? ' on' : ''}`} aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} />;
}

export function Rows({ rows, open }: { rows: SRow[]; open: (id: string) => void }) {
  return <>{rows.map((r) => r.sw
    ? <div key={r.id} class="srow sw-row"><button type="button" class="srow-name" onClick={() => open(r.id)}>{r.name}</button><Switch on={r.sw.on} label={r.name} onChange={(v) => r.sw!.set(v)} /></div>
    : <button key={r.id} type="button" class="srow" onClick={() => (r.act ? r.act() : open(r.id))}><span>{r.name}</span>{r.value && <span class="sval">{r.value}</span>}{!r.act && <Icon name="next" size={16} />}</button>)}</>;
}

