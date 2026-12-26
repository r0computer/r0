// The pictures attached to the message being written (U-manyimages: up to MAX_IMAGES).
import { dataUrl, imageCredits, type ImageAttachment } from '../lib/images.ts';
import { nCredits, providerName, type Config, type Model } from '../lib/api.ts';
import { pickable, type Verified } from '../lib/verify.ts';
import { Icon } from './icons.tsx';

export function ImageChips({ imgs, model, shielded, onRemove }: { imgs: ImageAttachment[]; model?: Model; /** APP-words: a Shielded model is picked */ shielded?: boolean; onRemove: (i: ImageAttachment) => void }) {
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
          <span class="small muted">Re-drawn on this device, which removes location and camera data.{one ? '' : ' Several images are made smaller to fit into one message.'} {shielded ? '' : 'Sent only inside the encrypted message to the enclave; never stored by r0. The prompt guard cannot read text inside images.'}</span>
          {shielded ? <><br /><span class="small warn-text">Shielded models do not take pictures: they are not sent. Pick a Verified model to send {one ? 'it' : 'them'}.</span></> : !model?.images && <><br /><span class="small warn-text">{model?.name ?? 'This model'} does not read images: it will be told {one ? 'an image was' : 'images were'} left out. Pick a model tagged "Reads images" to send {one ? 'it' : 'them'}.</span></>}
        </span>
      </span>
      {one && <button class="x" onClick={() => onRemove(one)} aria-label="Remove image"><Icon name="close" size={14} /></button>}
    </div>
  );
}

/** NIGHT-1e: pictures attached while the chat's model cannot read images. They wait here (not attached) until the
 *  user takes the model that reads them with one tap, or closes this. Its enclave is checked before the button shows. */
export function ImagesElsewhere({ cfg, to, same, v, busy, name, n, held, onSwitch, onClose }: { cfg: Config; to?: Model; same: boolean; v?: Verified; busy: boolean; name: string; n: number; held: boolean; onSwitch: () => void; onClose: () => void }) {
  const ok = !!to && pickable(v), where = to ? providerName(cfg, to.provider) : '';
  return (
    <div class="chip notice low search-else img-else" role="status">
      <span><Icon name="image" size={14} /><span>
        {name} does not read images{held ? `, so ${n === 1 ? 'your image is' : `your ${n} images are`} not attached yet` : ''}.{' '}
        {!to ? 'No listed model reads images right now.'
          : <>{same ? <>{where} runs the same model and reads images</> : <>{to.name} reads images</>} ({nCredits(to.credits)} a message).</>}
        {to && !ok && (busy ? ' Checking its enclave…' : ' Its enclave could not be verified, so it cannot be used now.')}
        {ok && v!.state === 'degraded' && ' Its enclave is partly verified; the badge says why.'}
      </span></span>
      <span>{ok && <button class="link" onClick={onSwitch}>{same ? `Use ${where}` : `Use ${to!.name}`}</button>}<button class="link" onClick={onClose}>{held ? 'Not now' : 'Close'}</button></span>
    </div>
  );
}
