// K1-wen (2): where a Base Account is made (trade card, Account): two short lines, the rest under "How this works",
// including what happens when the passkey is lost.
import { CREATE_HOW, createShort } from '../lib/baseAccount.ts';
import { isApple } from '../lib/shortcuts.ts';

export function CreateWalletLines({ apple = isApple() }: { apple?: boolean }) {
  const [a, b] = createShort(apple);
  return (
    <div class="wallet-lines">
      <p class="small muted">{a}<br />{b}</p>
      <details class="wallet-how">
        <summary class="small">How this works</summary>
        {CREATE_HOW.map((t) => <p class="small muted">{t}</p>)}
      </details>
    </div>
  );
}
