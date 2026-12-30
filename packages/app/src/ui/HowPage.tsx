import { Mark } from './Brand.tsx';
import { Icon } from './icons.tsx';
import { Providers } from './Providers.tsx';
import { PageLine, PageRows, usePageRow } from './PageParts.tsx';

const ROW_IDS = ['check', 'relay', 'credits', 'history', 'receipts', 'providers', 'limits'];
export function HowPage() {
  // Served from somewhere other than r0's own app (or a local test): a third party runs the relay.
  const thirdParty = location.hostname !== 'app.r0.computer' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1';
  // APP-rest point 1 (owner, 30 December): the line people know from the chat, three steps of one sentence, then rows
  // that open today's words, word for word, in a sheet. Nothing of today's page is gone.
  const [open, setOpen] = usePageRow('how', ROW_IDS);
  const pages: Record<string, { title: string; body: () => any }> = {
    check: { title: 'What your device checks', body: () => <ol class="how">
        <li><b>Your device checks the enclave first.</b> It asks the AI provider for a fresh hardware report with a random number only your device knows (an Intel TDX or AMD SEV-SNP report and NVIDIA GPU evidence at NEAR AI and Chutes; an AMD SEV-SNP or Intel TDX report plus a signed code release at Tinfoil). It checks the vendors' signatures, that the report is fresh, that the encryption key is inside the verified machine, and that the inference engine named in the report is not on r0's list of known-vulnerable builds.</li>
        <li><b>Then it encrypts your message to that key.</b> Only the attested enclave can decrypt it. r0's servers pass along ciphertext and cannot read prompts, answers, documents or images. An image is drawn again on your device first, which drops its location and camera data.</li>
    </ol> },
    relay: { title: 'The relay', body: () => <ul class="how how-one">
        <li><b>Through a relay.</b> Your request goes through a relay that sees your IP address but only an encrypted blob. The gateway that handles credits sees the blob, never your IP. {thirdParty
          ? <>This copy of the app is served by <b>{location.host}</b>, which also runs the relay; r0 runs only the gateway, so neither side alone sees both who you are and what you send. Check this copy on <a href="#/integrity">Verify this app</a>.</>
          : <>(On app.r0.computer r0 runs both parts. We say so because it matters: you are trusting that r0 doesn't combine the two logs, and neither part logs IPs or content. Anyone can run the relay instead: see <a href="https://docs.r0.computer/relay.html" target="_blank" rel="noopener noreferrer">Run a relay</a>.)</>}</li>
    </ul> },
    credits: { title: 'Credits', body: () => <ul class="how how-one">
        <li><b>Credits that can't be traced.</b> Credits are blind-signed tokens. r0 can't link a token you spend to the payment that bought it.</li>
    </ul> },
    history: { title: 'Your history', body: () => <ul class="how how-one">
        <li><b>History stays on your device</b>, encrypted with a key from your passkey or wallet. r0 has no readable copy: if you turn on sync, r0 stores only ciphertext that your devices alone can open.</li>
    </ul> },
    receipts: { title: 'Receipts', body: () => <ul class="how how-one">
        <li><b>Receipts.</b> Each text answer from a Verified model gets a signed receipt with the model, the enclave measurement and a salted hash of the conversation. Batches of receipt hashes are anchored on Base, usually within a minute (on Base Sepolia, a test network, until 2026-12-21); "Check on Base" on an answer, or the verify page, confirms it with the contract.</li>
    </ul> },
    providers: { title: 'Providers', body: () => <Providers bare /> },
    limits: { title: 'Limits, honestly', body: () => <>
      <ul>
        <li>Hardware enclaves can have bugs and side-channel attacks. Attestation proves what software started, not that it has no flaws. In Nov 2026 a bug in one inference server let an attacker run code inside such an enclave.</li>
        <li>You trust the chip vendors (Intel, AMD, NVIDIA) as roots of trust, and each provider (NEAR AI, Tinfoil) not to collude with hardware attackers.</li>
        <li>At Tinfoil your message is decrypted in the attested router VM (its source code is public), which forwards it to a verified enclave serving the model. Your device checks the router; the router checks the model enclave.</li>
        <li>The provider's model server code is identified by hashes and a signed deploy log, but you cannot rebuild it yourself yet.</li>
        <li>A valid hardware report does not mean the software has no bugs: a flaw in the inference engine can expose an attested server. r0 blocks engine builds with known vulnerabilities, not unknown ones. Hardware reports also do not cover someone with physical access to the server.</li>
        <li>Timing and message sizes are visible to r0 and the provider.</li>
        <li>Browser extensions that can read this site see your chats in plain text, because the page shows them decrypted. r0 cannot list or block them; it warns when something outside r0 changes the page, but an extension that only reads leaves no trace. For sensitive chats, use a browser profile with no extensions, a private window, or the command line.</li>
        <li>Some browser features send text to the browser's maker: cloud spell check (r0 turns spell check off in its fields; Settings can turn it back on) and built-in AI assistants that read the open page. Do not open the browser's assistant on this tab.</li>
        <li>In demo mode there is no real enclave, and the simulated one runs on r0's server.</li>
      </ul>
    </> },
  };
  return (
    <div class="page how-page">
      <a href="#/" class="back"><Icon name="back" size={14} /><Mark size={16} />r0</a>
      <PageLine />
      <h1>How r0 keeps your chats private</h1>
      <ol class="how-steps">
        <li>Your device checks the machine first.</li>
        <li>Your message is locked to that machine.</li>
        <li>A text answer comes back with a receipt.</li>
      </ol>
      <PageRows open={open} setOpen={setOpen} pages={pages} rows={ROW_IDS.map((id) => ({ id, name: pages[id].title }))} />
      <p class="small muted">This app includes open-source code from other projects: <a href="/third-party-licenses.txt" target="_blank" rel="noopener noreferrer">licences</a>.</p>
    </div>
  );
}
