// Prompt guard: what was found, before anything leaves the device. Used by the message box and the image tool.
import { KIND_LABEL, type Finding } from '../lib/promptGuard.ts';
import { nameList } from '../lib/msgDocs.ts';
import { Icon } from './icons.tsx';
import { SHIELDED_TRAVEL } from '../lib/shieldTurn.ts';

export function GuardPanel({ guard, image, incognito, demo, shielded, onRedact, onEdit, onRemoveDoc, onSend }: { guard: { msg: Finding[]; doc: Finding[]; from?: { name: string }[] }; image?: boolean; incognito: boolean; demo: boolean; /** APP-words: a Shielded model is picked */ shielded?: boolean; onRedact: () => void; onEdit: () => void; onRemoveDoc: () => void; onSend: () => void }) {
  const many = (guard.from?.length ?? 0) > 1;
  const item = (f: Finding) => `${KIND_LABEL[f.kind]} (${f.hint})`;
  const list = (fs: Finding[]) => fs.slice(0, 6).map((f, i) => <li key={i}>{item(f)}</li>);
  return (
    <div class="guard" role="alert" id={image ? 'guard-image' : 'guard-msg'}>
      <p class="guard-h"><Icon name="alert" size={14} />Check before sending</p>
      {guard.msg.length > 0 && <><p>Your {image ? 'description' : 'message'} looks like it contains:</p><ul>{list(guard.msg)}</ul></>}
      {guard.doc.length > 0 && <><p>{many ? `${nameList(guard.from!.map((d) => d.name))} look like they contain:` : 'The attached document looks like it contains:'}</p><ul>{list(guard.doc)}</ul></>}
      <p class="small muted">{demo ? "Demo mode: a simulator on r0's server answers and could read it" : shielded ? SHIELDED_TRAVEL : 'It travels encrypted and r0 cannot read it, but the model will'}{incognito || image ? '' : ', and the chat is saved on this device'}. This check ran on your device only.</p>
      <div class="guard-actions">
        {guard.msg.length > 0 && <button class="btn" onClick={onRedact}>Remove from {image ? 'description' : 'message'}</button>}
        {guard.msg.length > 0 && <button class="btn ghost" onClick={onEdit}>Edit</button>}
        {guard.doc.length > 0 && <button class="btn ghost" onClick={onRemoveDoc}>{many ? 'Remove these documents' : 'Remove document'}</button>}
        <button class="btn ghost" onClick={onSend}>Send anyway</button>
      </div>
    </div>
  );
}
