import { Brand } from './Brand.tsx';
// APP-look intro (owner, 29 December, app-look/intro/README.md): three pages, each with a short film of the robot, a
// line with three points (you read it, r0 can't, the machine reads it), a title, one sentence and two notes. Today's
// longer words of each step (the path of one message and what each hop sees) stand behind "More about this step".
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { HOPS, STEPS, SEES_LABEL, INTRO, INTRO_PAIRS, INTRO_GREEN_MS, introStill, markOnboarded, enclaveRunBy } from '../lib/onboarding.ts';
import { Icon } from './icons.tsx';

/** U-firstpaint: the step survives the change from the start screen's copy of the intro to the app's. */
let at = 0;
const DEMO_WARNING = 'r0 is in demo mode right now: the enclave is simulated on r0\'s server, so demo chats are not private.';
const src = (f: string) => `${import.meta.env.BASE_URL}intro/${f}`;

type Providers = { id: string; name: string; status?: string }[];

export function Onboarding({ onDone, demo, providers }: { onDone: () => void; demo?: boolean; /** REVIEW-B: from the live config, to name who runs the enclaves */ providers?: Providers }) {
  const [i, setI] = useState(at);
  const [more, setMore] = useState(false);
  const moreOpen = useRef(false); moreOpen.current = more; // read at key time: the listener may be older than the sheet
  const [green, setGreen] = useState(false);
  const [still] = useState(introStill);
  const head = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  const page = INTRO[i];
  const last = i === INTRO.length - 1;
  const finish = () => { at = 0; markOnboarded(); onDone(); };
  const go = (n: number) => setI((at = Math.max(0, Math.min(INTRO.length - 1, n))));
  useEffect(() => { if (first.current) { first.current = false; head.current?.focus({ preventScroll: true }); return; } head.current?.focus(); }, [i]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (moreOpen.current || e.defaultPrevented) return; // the sheet closes itself on Escape
      if ((e.target as HTMLElement)?.tagName === 'BUTTON' && e.key === 'Enter') return;
      if (e.key === 'ArrowRight') go(i + 1); else if (e.key === 'ArrowLeft') go(i - 1); else if (e.key === 'Escape') finish();
    };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [i]);
  return (
    <div class="onboard intro intro2">
      <div class="i2-scroll">
        <div class="i2-top">
          <Brand size={24} />
          <button class="link i2-skip" onClick={finish}>Skip<span class="sr-only"> intro</span></button>
        </div>
        <Films step={i} still={still} onGreen={setGreen} />
        <div class="i2-line" aria-hidden="true"><i /><i class={`g ${last && green ? 'on' : ''}`} /></div>
        <ol class="i2-pairs" aria-label="Path of a message">
          {INTRO_PAIRS.map(([a, b], n) => <li key={a} class={n === i ? 'on' : ''} aria-current={n === i ? 'step' : undefined}><b>{a}</b><span>{b}</span></li>)}
        </ol>
        <div class="i2-text">
          <p class="sr-only step-count" aria-live="polite">Step {i + 1} of {INTRO.length}</p>
          <h1 class="intro-h" tabIndex={-1} ref={head}>{page.title}</h1>
          <p class="i2-sentence">{page.line}</p>
          <ul class="i2-notes">
            {page.notes.map((n) => <li key={n.text} class={n.yes ? 'yes' : 'no'}><Icon name={n.yes ? 'check' : 'cross'} size={20} /><span>{i === 1 && <span class="sr-only">{n.yes ? 'Sees: ' : 'Cannot see: '}</span>}{n.text}</span></li>)}
          </ul>
          {last && demo && <p class="callout small">{DEMO_WARNING}</p>}
          <button class="link i2-more" aria-haspopup="dialog" onClick={() => setMore(true)}>More about this step</button>
        </div>
      </div>
      <div class="intro-nav i2-nav">
        {i > 0 ? <button class="btn ghost" onClick={() => go(i - 1)}>Back</button> : <span />}
        <div class="dots" aria-hidden="true">{INTRO.map((_, n) => <span key={n} class={n === i ? 'on' : ''} />)}</div>
        {last ? <button class="btn" onClick={finish}>Start</button> : <button class="btn" onClick={() => go(i + 1)}>Next</button>}
      </div>
      {more && <StepSheet i={i} demo={demo} providers={providers} onClose={() => setMore(false)} />}
    </div>
  );
}

/** The films: film 1 with the intro, film n+1 while page n is open, each kept once loaded. It plays once when its page
 *  opens and stays on its last frame; a tap plays it again. Reduced motion, data saving or a refused play: the last
 *  picture, nothing moves. */
function Films({ step, still, onGreen }: { step: number; still: boolean; onGreen: (on: boolean) => void }) {
  const [upTo, setUpTo] = useState(step + 1); // highest film index mounted (loads it)
  const [stopped, setStopped] = useState<Record<number, boolean>>({});
  const vids = useRef<(HTMLVideoElement | null)[]>([]);
  const timer = useRef(0);
  useEffect(() => { setUpTo((u) => Math.max(u, step + 1)); }, [step]);
  const play = (n: number) => {
    clearTimeout(timer.current);
    const lastPage = n === INTRO.length - 1;
    if (still || stopped[n]) { onGreen(lastPage); return; }
    const v = vids.current[n];
    if (!v) return;
    onGreen(false);
    try { v.currentTime = 0; } catch { /* not loaded yet */ }
    v.play().then(() => { if (lastPage) timer.current = window.setTimeout(() => onGreen(true), INTRO_GREEN_MS); })
      .catch((e) => {
        if (e?.name === 'AbortError') return; // paused by a page change or a second tap: not a refusal
        setStopped((s) => ({ ...s, [n]: true })); onGreen(lastPage); // refused (low power mode) or no playable file
      });
  };
  useLayoutEffect(() => {
    vids.current.forEach((v, n) => { if (v && n !== step && !v.paused) v.pause(); });
    play(step);
    return () => clearTimeout(timer.current);
  }, [step]);
  return (
    <div class="i2-film">
      {INTRO.slice(0, Math.min(INTRO.length, upTo + 1)).map((p, n) => (still || stopped[n])
        ? <img key={p.film} class="i2-media" hidden={n !== step} src={src(`${p.film}.webp`)} alt="" width={780} height={600} />
        : <video key={p.film} class="i2-media" hidden={n !== step} ref={(el) => { vids.current[n] = el; }} muted playsInline preload="auto"
            poster={src(`${p.film}-first.webp`)} aria-hidden="true" onClick={() => play(n)}>
            <source src={src(`${p.film}.mp4`)} type="video/mp4" />
            <source src={src(`${p.film}.webm`)} type="video/webm" />
          </video>)}
    </div>
  );
}

/** "More about this step": everything the step said before the films, word for word (who runs each part, what it
 *  sees and can't see, the note, and in demo mode the warning). A sheet on the phone, 440 px wide on the desktop. */
function StepSheet({ i, demo, providers, onClose }: { i: number; demo?: boolean; providers?: Providers; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const step = STEPS[i];
  const focus = HOPS.filter((h) => step.focus.includes(h.id));
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('.sheet-title')?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
      if (e.key !== 'Tab' || !ref.current) return;
      const f = [...ref.current.querySelectorAll<HTMLElement>('button, a[href]')];
      if (!f.length) return;
      const cur = document.activeElement;
      if (e.shiftKey && (cur === f[0] || !ref.current.contains(cur))) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && (cur === f[f.length - 1] || !ref.current.contains(cur))) { e.preventDefault(); f[0].focus(); }
    };
    addEventListener('keydown', k);
    return () => { removeEventListener('keydown', k); before?.focus?.(); };
  }, []);
  return (
    <div class="sheet-bg" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="sheet intro-sheet" role="dialog" aria-modal="true" aria-label={step.title} ref={ref}>
        <div class="sheet-head"><span class="grab" aria-hidden="true" /><h2 class="sheet-title" tabIndex={-1}>{step.title}</h2><button class="x" onClick={onClose} aria-label="Close"><Icon name="close" /></button></div>
        <div class="sheet-body">
          <p class="small muted">Step {i + 1} of {STEPS.length}</p>
          <p>{step.body}</p>
          <div class="sees-grid">
            {focus.map((h) => (
              <section key={h.id} class="sees-card" aria-label={SEES_LABEL[h.id]}>
                <h3>{h.name} <span class="small muted">run by {h.id === 'enclave' && !demo ? enclaveRunBy(providers) : h.runBy}</span></h3>
                <ul class="sees">
                  {h.sees.map((t) => <li key={t} class="yes"><Icon name="check" size={13} /><span><span class="sr-only">Sees: </span>{t}</span></li>)}
                  {h.cannotSee.map((t) => <li key={t} class="no"><Icon name="cross" size={13} /><span><span class="sr-only">Cannot see: </span>{t}</span></li>)}
                </ul>
              </section>
            ))}
          </div>
          {step.note && <p class="small muted intro-note">{step.note}</p>}
          {i === STEPS.length - 1 && demo && <p class="callout small">{DEMO_WARNING}</p>}
        </div>
      </div>
    </div>
  );
}
