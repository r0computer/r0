import { Brand } from './Brand.tsx';
// Three short screens: the path of one message (device, relay, gateway, sealed enclave) and what each hop sees.
import { useEffect, useRef, useState } from 'preact/hooks';
import { HOPS, STEPS, markOnboarded, type Hop } from '../lib/onboarding.ts';
import { Icon, type IconName } from './icons.tsx';

const HOP_ICON: Record<Hop, IconName> = { device: 'device', relay: 'relay', gateway: 'gateway', enclave: 'lock' };

/** U-firstpaint: the step survives the change from the start screen's copy of the intro to the app's. */
let at = 0;

export function Onboarding({ onDone, demo }: { onDone: () => void; demo?: boolean }) {
  const [i, setI] = useState(at);
  const head = useRef<HTMLHeadingElement>(null);
  const step = STEPS[i];
  const last = i === STEPS.length - 1;
  const finish = () => { at = 0; markOnboarded(); onDone(); };
  const go = (n: number) => setI((at = Math.max(0, Math.min(STEPS.length - 1, n))));
  useEffect(() => { head.current?.focus(); }, [i]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'BUTTON' && e.key === 'Enter') return;
      if (e.key === 'ArrowRight') go(i + 1); else if (e.key === 'ArrowLeft') go(i - 1); else if (e.key === 'Escape') finish();
    };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [i]);
  const focus = HOPS.filter((h) => step.focus.includes(h.id));
  return (
    <div class="onboard intro">
      <div class="intro-main">
      <div class="intro-top">
        <Brand size={24} />
        <button class="link muted" onClick={finish}>Skip intro</button>
      </div>
      <ol class="path" aria-label="Path of a message">
        {HOPS.map((h, n) => (
          <li key={h.id} class={`hop ${step.focus.includes(h.id) ? 'on' : ''} ${HOPS.findIndex((x) => step.focus.includes(x.id)) > n ? 'past' : ''}`} aria-current={step.focus.includes(h.id) ? 'step' : undefined}>
            <span class="hop-ic"><Icon name={HOP_ICON[h.id]} size={18} /></span>
            <span class="hop-name">{h.name}</span>
          </li>
        ))}
      </ol>
      <p class="small muted step-count" aria-live="polite">Step {i + 1} of {STEPS.length}</p>
      <h1 class="intro-h" tabIndex={-1} ref={head}>{step.title}</h1>
      <p class="lead">{step.body}</p>
      <div class="sees-grid">
        {focus.map((h) => (
          <section key={h.id} class="sees-card" aria-label={`What the ${h.name.toLowerCase()} sees`}>
            <h3>{h.name} <span class="small muted">run by {h.runBy}</span></h3>
            <ul class="sees">
              {h.sees.map((t) => <li key={t} class="yes"><Icon name="check" size={13} /><span><span class="sr-only">Sees: </span>{t}</span></li>)}
              {h.cannotSee.map((t) => <li key={t} class="no"><Icon name="cross" size={13} /><span><span class="sr-only">Cannot see: </span>{t}</span></li>)}
            </ul>
          </section>
        ))}
      </div>
      {step.note && <p class="small muted intro-note">{step.note}</p>}
      {last && demo && <p class="callout small">r0 is in demo mode right now: the enclave is simulated on r0's server, so demo chats are not private.</p>}
      </div>
      <div class="intro-nav">
        {i > 0 ? <button class="btn ghost" onClick={() => go(i - 1)}><Icon name="back" />Back</button> : <span />}
        <div class="dots" aria-hidden="true">{STEPS.map((_, n) => <span key={n} class={n === i ? 'on' : ''} />)}</div>
        {last ? <button class="btn" onClick={finish}>Set up this device</button> : <button class="btn" onClick={() => go(i + 1)}>Next<Icon name="next" /></button>}
      </div>
    </div>
  );
}
