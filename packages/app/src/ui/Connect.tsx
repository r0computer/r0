// M1b: the consent page of r0's remote MCP server (#/connect/<id>) and Settings > Connected assistants.
import { CODE_FIELD } from '../lib/typing.ts';
import { useEffect, useState } from 'preact/hooks';
import type { Config } from '../lib/api.ts';
import { nCredits } from '../lib/api.ts';
import * as connect from '../lib/connect.ts';
import { balance } from '../lib/credits.ts';
import { Icon } from './icons.tsx';
import { Mark } from './Brand.tsx';

const DOCS = 'https://docs.r0.computer/mcp.html';
const LOCAL = 'https://docs.r0.computer/mcp.html#set-it-up';

/** What changes with a remote connection, said once in the same words on both screens. */
function Sees() {
  return (
    <div class="callout small connect-sees">
      <p><b>Checks run on r0's server. For checks on your own machine, use the <a href={LOCAL} target="_blank" rel="noopener noreferrer">local version</a>.</b></p>
      <p>In the app, your device checks the enclave and encrypts your text. Through this connection r0's server does both, so it reads the questions and answers the assistant sends. The assistant's company reads them too. r0 does not see your address: the assistant's servers call r0.</p>
    </div>
  );
}

export function ConnectPage({ cfg, id, onDone }: { cfg: Config; id: string; onDone: () => void }) {
  const [p, setP] = useState<connect.Pending>();
  const [have, setHave] = useState<number>();
  const [n, setN] = useState(0);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void connect.pending(cfg, id).then(setP).catch((e) => setErr(e.message));
    void balance(cfg).then((b) => { setHave(b); setN(Math.min(20, b)); });
  }, [id]);

  async function go(yes: boolean) {
    setBusy(true); setErr('');
    try { location.assign(yes ? await connect.approve(cfg, id, n) : await connect.decline(cfg, id)); }
    catch (e: any) { setErr(e.message); setBusy(false); }
  }

  return (
    <div class="page connect-page">
      <a href="#/" class="back" onClick={(e) => { e.preventDefault(); onDone(); }}><Icon name="back" size={14} /><Mark size={16} />r0</a>
        <h1>Connect an assistant</h1>
        {!p && !err && <p class="small muted" role="status">Reading the request…</p>}
        {err && !p && <><p class="error" role="alert">{err}</p><button class="btn ghost" onClick={onDone}>Back to r0</button></>}
        {p && <>
          <p><b class="connect-client">{p.client}</b> asks to use r0 models through r0's remote MCP server. After you answer, you go back to <b class="mono">{p.redirectHost}</b>.</p>
          <p class="small">Continue only if you started this in an assistant at that address. Any website can give itself any name; the address is what r0 checked.</p>
          <Sees />
          <h3>Credits for this connection</h3>
          <p class="small muted">The assistant pays for each message with credits you move to it now. Unspent ones come back when you take them back or disconnect, in Settings, Connected assistants. You have {have === undefined ? '…' : nCredits(have)} on this device.</p>
          <label for="cn">Credits to move</label>
          <input id="cn" {...CODE_FIELD} type="number" inputMode="numeric" min={0} max={Math.min(connect.MAX_MOVE, have ?? 0)} value={n}
            onInput={(e) => setN(Math.max(0, Math.min(connect.MAX_MOVE, have ?? 0, Math.floor(Number((e.target as HTMLInputElement).value) || 0))))} />
          {have === 0 && <p class="small muted">You have no credits on this device. You can connect now and add credits later; until then the assistant's messages are refused.</p>}
          {err && <p class="error" role="alert">{err}</p>}
          <div class="row-btns">
            <button class="btn" disabled={busy} onClick={() => void go(true)}>Connect{n ? ` with ${nCredits(n)}` : ''}</button>
            <button class="btn ghost" disabled={busy} onClick={() => void go(false)}>Decline</button>
          </div>
          <p class="small muted">This request ends in {Math.max(1, Math.round(p.expiresIn / 60))} min. <a href={DOCS} target="_blank" rel="noopener noreferrer">How the remote server works</a></p>
        </>}
    </div>
  );
}

export function ConnectionsSheet({ cfg, onChange }: { cfg: Config; onChange?: () => void }) {
  const [items, setItems] = useState<connect.Connection[]>();
  const [st, setSt] = useState<Record<string, connect.Status | string>>({});
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const load = async () => {
    const l = await connect.list();
    setItems(l);
    for (const k of l) void connect.status(cfg, k).then((s) => setSt((x) => ({ ...x, [k.id]: s }))).catch((e) => setSt((x) => ({ ...x, [k.id]: e.message })));
  };
  useEffect(() => { void load(); }, []);
  const run = async (f: () => Promise<string>) => {
    setErr(''); setMsg('');
    try { setMsg(await f()); await load(); onChange?.(); } catch (e: any) { setErr(e.message); await load(); }
  };
  const add = (k: connect.Connection) => run(async () => {
    const t = prompt(`How many credits to add to ${k.client}?`, '20');
    if (!t) return '';
    const s = await connect.addCredits(cfg, k, Math.floor(Number(t)));
    return `${k.client} now has ${nCredits(s.credits)}.`;
  });
  const back = (k: connect.Connection) => run(async () => `${nCredits(await connect.takeBack(cfg, k))} came back to this device.`);
  const off = (k: connect.Connection) => run(async () => {
    if (!confirm(`Disconnect ${k.client}? It can no longer use r0, and its unspent credits come back to this device.`)) return '';
    return `Disconnected. ${nCredits(await connect.disconnect(cfg, k))} came back to this device.`;
  });

  return (
    <div class="connections">
      <p class="small muted">Web assistants you connected to r0's remote MCP server, at {cfg.remoteMcp?.url ?? 'mcp.r0.computer'}. Add it as a connector in the assistant; it opens this app to ask you.</p>
      <Sees />
      {msg && <p class="small" role="status">{msg}</p>}
      {err && <p class="error" role="alert">{err}</p>}
      {items === undefined ? <p class="small muted">Loading…</p> : items.length === 0 ? <p class="small muted">No assistant is connected.</p> : (
        <ul class="personas">
          {items.map((k) => {
            const s = st[k.id];
            return (
              <li key={k.id} class="persona">
                <div class="persona-main">
                  <p class="small"><b>{k.client}</b></p>
                  <p class="small muted">{s === undefined ? 'Checking…' : typeof s === 'string' ? s : `${nCredits(s.credits)} left · ${s.calls} message${s.calls === 1 ? '' : 's'}${s.connected ? '' : ' · signed out'}`}</p>
                </div>
                <div class="persona-acts">
                  <button class="link" onClick={() => void add(k)} aria-label={`Add credits to ${k.client}`}>Add credits</button>
                  <button class="link" onClick={() => void back(k)} aria-label={`Take credits back from ${k.client}`}>Take back</button>
                  <button class="link danger" onClick={() => void off(k)} aria-label={`Disconnect ${k.client}`}>Disconnect</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <p class="small muted">Each connection's key is kept only in your encrypted history and in backups that include credits; it is not synced. Panic wipe erases it here; the credits it holds stay with the connection until it ends.</p>
    </div>
  );
}
