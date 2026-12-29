// U-starter: "Explain how you know which model answered me" is answered by the app, not the model (which knows
// nothing about r0). Nothing is sent and no credits are used.
import { useEffect, useState } from 'preact/hooks';
import { stateLabel } from './Badge.tsx';
import { lastReceipt, type LastReceipt } from '../lib/lastReceipt.ts';
import { localDateTime } from '../lib/localTime.ts';

export function HowKnowCard({ v, modelName, shielded, incognito, onVerify, onReceipt, onClose }: {
  v?: Parameters<typeof stateLabel>[0]; modelName: string; /** APP-words: a Shielded model is picked: no enclave, no receipt */ shielded?: boolean; incognito?: boolean;
  onVerify: () => void; onReceipt: (r: LastReceipt) => void; onClose: () => void;
}) {
  const [last, setLast] = useState<LastReceipt | null>();
  useEffect(() => { lastReceipt().then((r) => setLast(r ?? null)).catch(() => setLast(null)); }, []);
  const s = stateLabel(v);
  return (
    <section class="howknow" aria-labelledby="howknow-h" role="region">
      <h3 id="howknow-h">How r0 knows which model answered</h3>
      <p class="small muted">Answered by the app. Nothing was sent to the model and no credits were used.</p>
      {shielded ? <>
        <p class="small"><b>{modelName}</b> is a Shielded model. It runs at an outside provider, not in a verified hardware enclave, so r0 cannot prove which model answered: the provider says so, and r0's gateway passes on what it sends back.</p>
        <ol class="small">
          <li>Before sending, your device swaps the personal details it detects for placeholders. Some can be missed.</li>
          <li>r0's gateway passes the swapped text on to the provider, which reads it and answers.</li>
          <li>Your device puts the real details back into the answer. There is no hardware check and no receipt for Shielded answers.</li>
        </ol>
        <p class="small">To get an answer whose model is checked in hardware, with a receipt, pick a model marked Verified.</p>
        <div class="howknow-actions"><button class="link" onClick={onClose}>Close</button></div>
      </> : <>
      <ol class="small">
        <li>Before anything is sent, your device asks the enclave serving <b>{modelName}</b> for a hardware report that includes a fresh random number from your device, so the report cannot be an old copy.</li>
        <li>The chip maker (Intel or AMD) signs that report, and NVIDIA signs the report of the GPUs. Your device checks those signatures, the enclave's measurements, and that the encryption key in the report belongs to that enclave.</li>
        <li>Your message is encrypted on this device to that key, so only that enclave can read it. If a check fails, nothing is sent.</li>
        <li>Each text answer comes with a receipt signed by r0 and by the enclave. Its hash is anchored on Base, so anyone can check it later.</li>
      </ol>
      {v?.state === 'demo' && <p class="small warn-text">Demo mode: a simulator on r0's server answers, so none of this hardware protection applies.</p>}
      <p class="small">This model right now: <span class={`pill ${s.cls}`}>{s.text}</span></p>
      <div class="howknow-actions">
        <button class="btn" onClick={onVerify}>Open the checks for {modelName}</button>
        {last && <button class="btn" onClick={() => onReceipt(last)}>Show my last receipt</button>}
        <button class="link" onClick={onClose}>Close</button>
      </div>
      {last === null && <p class="small muted">{incognito ? 'No receipt on this device yet.' : 'No receipt on this device yet: your first answer will have one.'}</p>}
      {last && <p class="small muted">Last receipt: {last.msg.model ?? 'model'} in "{last.chatTitle}", {localDateTime(last.msg.at)}.</p>}
      </>}
    </section>
  );
}
