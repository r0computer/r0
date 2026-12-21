// The pictures attached to the message being written (U-manyimages: up to MAX_IMAGES).
import { dataUrl, imageCredits, type ImageAttachment } from '../lib/images.ts';
import type { Model } from '../lib/api.ts';
import { Icon } from './icons.tsx';

export function ImageChips({ imgs, model, onRemove }: { imgs: ImageAttachment[]; model?: Model; onRemove: (i: ImageAttachment) => void }) {
  if (!imgs.length) return null;
  const one = imgs.length === 1 ? imgs[0] : undefined;
  const cost = model?.creditsPer64k !== undefined ? imageCredits(imgs, model.creditsPer64k) : undefined;
  const thumb = (i: ImageAttachment) => <img class="img-thumb" src={dataUrl(i)} alt="" width={48} height={Math.max(1, Math.round(48 * i.h / i.w))} />;
  const price = cost !== undefined ? ` · about +${cost} credit${cost === 1 ? '' : 's'}` : '';
  return (
    <div class={`chip doc-chip img-chip ${one ? '' : 'many'}`}>
      <span>
        {one && thumb(one)}
        <span>
          {one ? <><b>{one.name}</b> <span class="muted">· {one.w}×{one.h}{price}</span><br /></>
            : <><b>{imgs.length} images</b> <span class="muted">· sent in this order{price}</span>
              <ol class="img-row">{imgs.map((i) => <li key={i.sha256}>{thumb(i)}<span class="img-name small">{i.name}</span><button class="x" onClick={() => onRemove(i)} aria-label={`Remove image ${i.name}`}><Icon name="close" size={14} /></button></li>)}</ol></>}
          <span class="small muted">Re-drawn on this device, which removes location and camera data.{one ? '' : ' Several images are made smaller to fit into one message.'} Sent only inside the encrypted message to the enclave; never stored by r0. The prompt guard cannot read text inside images.</span>
          {!model?.images && <><br /><span class="small warn-text">{model?.name ?? 'This model'} does not read images: it will be told {one ? 'an image was' : 'images were'} left out. Pick a model tagged "Reads images" to send {one ? 'it' : 'them'}.</span></>}
        </span>
      </span>
      {one && <button class="x" onClick={() => onRemove(one)} aria-label="Remove image"><Icon name="close" size={14} /></button>}
    </div>
  );
}
