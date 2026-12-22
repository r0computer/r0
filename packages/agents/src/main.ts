// X7: agents.r0.computer. No framework, no third-party code. It talks only to api.r0.computer (the demo's state and its
// start button); the agent text is built into the page.
import agentText from '../public/agent.md?raw';
import { API, NAMES, liveOffered, pick, reflow, quota, refused, safeLink, showing, stepText, type DemoState, type Run, type Step } from './demo.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

// The switch. Display follows :target in CSS (so it works without JavaScript); this keeps aria-current right and moves
// focus to the view a keyboard or screen-reader user just chose.
$('agent-text').textContent = reflow(agentText); // agent.md itself keeps its line breaks
function syncView(focus: boolean) {
  const agent = location.hash === '#agent';
  $(agent ? 'to-agent' : 'to-human').setAttribute('aria-current', 'page'); $(agent ? 'to-human' : 'to-agent').removeAttribute('aria-current');
  document.title = agent ? 'r0 for agents (plain text)' : 'r0 for agents: open models in verified hardware, paid by the agent';
  if (focus) $(agent ? 'agent' : 'human').focus({ preventScroll: true });
}
syncView(false);
addEventListener('hashchange', () => { syncView(true); scrollTo(0, 0); });

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-copy]')) {
  const from = $(b.dataset.copy!); let timer = 0;
  b.hidden = false;
  b.addEventListener('click', async () => {
    let done = 'Copied';
    try { await navigator.clipboard.writeText(from.textContent!); }
    catch { getSelection()?.selectAllChildren(from); done = 'Selected'; }
    b.textContent = done; clearTimeout(timer);
    timer = window.setTimeout(() => { b.textContent = 'Copy'; }, 2000);
  });
}

// --- the demo ---
const steps = $('steps'), stateLine = $('run-state'), replayBtn = $<HTMLButtonElement>('replay'), liveBtn = $<HTMLButtonElement>('go-live'), quotaEl = $('quota');
const SVG = 'http://www.w3.org/2000/svg';
function mark(state: Step['state']): SVGSVGElement {
  const s = document.createElementNS(SVG, 'svg'); s.setAttribute('viewBox', '0 0 22 22'); s.setAttribute('class', 'mark'); s.setAttribute('aria-hidden', 'true');
  const c = document.createElementNS(SVG, 'circle'); c.setAttribute('cx', '11'); c.setAttribute('cy', '11'); c.setAttribute('r', '9.5'); c.setAttribute('fill', 'none'); c.setAttribute('stroke', 'currentColor'); c.setAttribute('stroke-width', '1.5');
  s.append(c);
  const p = document.createElementNS(SVG, 'path'); p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'currentColor'); p.setAttribute('stroke-width', '1.8'); p.setAttribute('stroke-linecap', 'round');
  if (state === 'ok') p.setAttribute('d', 'M6.5 11.5l3 3 6-7');
  else if (state === 'fail') p.setAttribute('d', 'M7.5 7.5l7 7M14.5 7.5l-7 7');
  else if (state === 'run') { p.setAttribute('d', 'M7 11h.01M11 11h.01M15 11h.01'); p.setAttribute('stroke-width', '2.6'); }
  if (p.getAttribute('d')) s.append(p);
  return s;
}
const SAY: Record<Step['state'], string> = { ok: 'done', fail: 'failed', run: 'in progress', wait: 'not reached' };
function drawSteps(list: Step[]) {
  const items = list.map((s) => {
    const li = document.createElement('li'); li.dataset.state = s.state; li.dataset.step = s.id;
    const name = document.createElement('span'); name.className = 'name'; name.textContent = NAMES[s.id] ?? s.id;
    const sr = document.createElement('span'); sr.className = 'sr'; sr.textContent = `, ${SAY[s.state]}: `; name.append(sr);
    const text = document.createElement('span'); text.className = 'text'; text.textContent = stepText(s);
    li.append(mark(s.state), name, text);
    const links = (s.links ?? []).filter((l) => safeLink(l.href));
    if (links.length) {
      const box = document.createElement('span'); box.className = 'links';
      for (const l of links) { const a = document.createElement('a'); a.href = l.href; a.textContent = l.text; a.target = '_blank'; a.rel = 'noopener noreferrer'; box.append(a); }
      li.append(box);
    }
    return li;
  });
  steps.replaceChildren(...items);
}
function drawAnswer(r?: Run) {
  const show = !!r?.answer && r.steps.every((s) => s.state === 'ok');
  $('answer').hidden = !show;
  if (!show) return;
  $('answer-text').textContent = r!.answer!;
  $('answer-receipt').textContent = r!.receiptHash ? `Receipt ${r!.receiptHash} · ${r!.model}` : r!.model;
}

let state: DemoState | undefined, playing = 0;
async function load(): Promise<DemoState | undefined> {
  try {
    const r = await fetch(`${API}/demo/agent`, { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return undefined;
    const j = await r.json();
    return j && typeof j === 'object' && Array.isArray(j.last?.steps ?? []) ? j as DemoState : undefined;
  } catch { return undefined; }
}
function controls() {
  quotaEl.textContent = quota(state);
  liveBtn.hidden = !liveOffered(state); liveBtn.disabled = !state?.canRun;
  replayBtn.hidden = !state?.last || !!state.current;
}
/** Shows a finished run step by step, as the agent took it (all at once with reduced motion). */
async function replay(r: Run, mode: 'replay' | 'latest') {
  const me = ++playing;
  stateLine.textContent = showing(state, mode);
  if (reduced) { drawSteps(r.steps); drawAnswer(r); return; }
  drawAnswer(undefined);
  const shown: Step[] = r.steps.map((s) => ({ ...s, state: 'wait', text: '', links: undefined }));
  drawSteps(shown);
  for (let i = 0; i < r.steps.length; i++) {
    if (r.steps[i].state === 'wait') break;
    shown[i] = { ...r.steps[i], state: 'run' }; drawSteps(shown);
    await new Promise((ok) => setTimeout(ok, 700));
    if (me !== playing) return;
    shown[i] = r.steps[i]; drawSteps(shown);
    await new Promise((ok) => setTimeout(ok, 350));
    if (me !== playing) return;
  }
  drawAnswer(r);
}
async function follow() {
  const me = ++playing;
  liveBtn.disabled = true; replayBtn.hidden = true;
  for (let i = 0; i < 200 && me === playing; i++) {
    const s = await load();
    if (s) state = s;
    if (!s?.current) break;
    stateLine.textContent = showing(state, 'live');
    drawSteps(s.current.steps); drawAnswer(undefined);
    await new Promise((ok) => setTimeout(ok, 1500));
  }
  if (me !== playing) return;
  const done = state?.latest;
  if (done) { stateLine.textContent = done.ok ? `Live run ${done.id} finished just now.` : `Live run ${done.id} stopped. The steps say where and why.`; drawSteps(done.steps); drawAnswer(done); }
  controls();
}
async function start() {
  state = await load();
  if (!state) { stateLine.textContent = showing(undefined, 'error'); drawSteps([]); return; }
  controls();
  const p = pick(state);
  if (p.mode === 'live') return follow();
  if (p.run) return replay(p.run, 'replay');
  stateLine.textContent = showing(state, 'none');
  drawSteps((['wallet', 'enclave', 'pay', 'ask', 'answer'] as const).map((id) => ({ id, state: 'wait', text: '' })));
}
replayBtn.addEventListener('click', () => { if (state?.last) void replay(state.last, 'replay'); });
liveBtn.addEventListener('click', async () => {
  liveBtn.disabled = true;
  try {
    const r = await fetch(`${API}/demo/agent/run`, { method: 'POST', credentials: 'omit', cache: 'no-store' });
    const j = await r.json().catch(() => ({}));
    if (r.status === 202 || r.status === 409) { void follow(); return; }
    quotaEl.textContent = refused(r.status, j);
  } catch { quotaEl.textContent = 'The live run could not start. Try again in a minute.'; }
  state = (await load()) ?? state; liveBtn.disabled = !state?.canRun;
});
void start();
