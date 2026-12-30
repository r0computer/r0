// Onboarding content: the path of one message and what each hop can see.
// Kept as data so tests can check it against the architecture table (docs/architecture.md, "Who can see what").

export type Hop = 'device' | 'relay' | 'gateway' | 'enclave';

export interface HopInfo { id: Hop; name: string; runBy: string; sees: string[]; cannotSee: string[] }

/** REVIEW-A: the card's label for screen readers, written out per hop (built from the name it read "What the your device sees"). */
export const SEES_LABEL: Record<Hop, string> = { device: 'What your device sees', relay: 'What the relay sees', gateway: 'What the gateway sees', enclave: 'What the verified enclave sees' };

export const HOPS: HopInfo[] = [
  {
    id: 'device', name: 'Your device', runBy: 'you',
    sees: ['Your words and the answers', 'Your chat history, encrypted at rest with your key'],
    cannotSee: [],
  },
  {
    id: 'relay', name: 'Relay', runBy: 'r0 today, an independent operator soon',
    sees: ['Your IP address', 'The size and timing of an encrypted envelope'],
    cannotSee: ['Your words or the answers', 'Which model you use', 'Your credit tokens'],
  },
  {
    id: 'gateway', name: 'Gateway', runBy: 'r0',
    sees: ['An encrypted envelope', 'Which model, message size and timing', 'One-time credit tokens'],
    cannotSee: ['Your words or the answers', 'Your IP address on chat requests', 'Which payment bought the credits'],
  },
  {
    id: 'enclave', name: 'Verified enclave', runBy: 'the model provider, on Intel TDX or AMD SEV-SNP machines with NVIDIA confidential GPUs',
    sees: ['Your words, only inside encrypted hardware memory', 'The answer it writes'],
    cannotSee: ['Your IP address', 'Who you are (there is no account)'],
  },
];

/** REVIEW-B: who runs the enclave, with the providers named from the live config ("today NEAR AI, Tinfoil and
 *  Chutes"). Without a config (first paint, offline) it says "the model provider". */
export function enclaveRunBy(providers?: { id: string; name: string; status?: string }[]): string {
  const names = (providers ?? []).filter((p) => p.status === 'live' && !p.id.startsWith('r0-demo')).map((p) => p.name);
  const base = HOPS.find((h) => h.id === 'enclave')!.runBy;
  if (!names.length) return base;
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return base.replace('the model provider', names.length === 1 ? `the model provider (today ${list})` : `the model providers (today ${list})`);
}

export interface Step { title: string; body: string; focus: Hop[]; note?: string }

export const STEPS: Step[] = [
  {
    title: 'It starts on your device',
    body: 'Before anything is sent, your device asks the enclave for a fresh hardware report and checks it. Then it encrypts your message to a key that only that enclave holds.',
    focus: ['device'],
    note: 'The model does not run on your device: it runs on a remote server, inside that enclave. Only your chat history stays on your device, encrypted.',
  },
  {
    title: 'The middle sees only an envelope',
    body: 'The relay knows your IP address but cannot open the envelope. The gateway checks your credits and forwards the envelope. Chat requests reach it without your IP address.',
    focus: ['relay', 'gateway'],
    note: 'Today r0 runs both the relay and the gateway, so you trust r0 not to combine what they see. Neither can read your messages. The app already works with an independent relay; running one is coming soon.',
  },
  {
    title: 'Only the verified enclave can open it',
    body: 'The model runs inside hardware that encrypts its memory and proves what software it started. It reads your message, writes the answer and encrypts it back to you. You get a signed receipt for each text answer.',
    focus: ['enclave'],
    note: 'Attestation proves what software started. It does not prove that software has no bugs.',
  },
];

/** APP-look intro (owner, 29 December, app-look/intro/README.md): the short words of each page, with a film of the
 *  robot. Today's longer STEPS above stay behind "More about this step", word for word. */
export interface IntroNote { yes: boolean; text: string }
export interface IntroPage { title: string; line: string; notes: [IntroNote, IntroNote]; film: 's1' | 's2' | 's3' }
export const INTRO: IntroPage[] = [
  { title: 'It starts on your device', line: 'Nothing leaves before the machine has proved itself.', film: 's1',
    notes: [{ yes: true, text: 'Your words and your history stay with you' }, { yes: true, text: 'Your history is locked with your own key' }] },
  { title: 'r0 carries it and can\u2019t read it', line: 'To us your message is a closed envelope.', film: 's2',
    notes: [{ yes: true, text: 'We see its size, the time, the model and your IP address' }, { yes: false, text: 'We don\u2019t see your words or the answer' }] },
  { title: 'Only the checked machine opens it', line: 'It reads, answers and closes the envelope again.', film: 's3',
    notes: [{ yes: true, text: 'It showed what software it runs before you sent anything' }, { yes: true, text: 'Every text answer comes with a receipt' }] },
];
/** The three pairs under the line; the pair of the page is white. */
export const INTRO_PAIRS: [string, string][] = [['you', 'read it'], ['r0', 'can\u2019t'], ['the machine', 'reads it']];
/** Page 3: the right point turns green when the light on the machine does. */
export const INTRO_GREEN_MS = 2300;
/** No film with reduced motion or data saving: the last picture stands there. */
export const introStill = () => {
  try { return matchMedia('(prefers-reduced-motion: reduce)').matches || !!(navigator as any).connection?.saveData; } catch { return false; }
};

export const ONBOARDED_KEY = 'r0-onboarded-v1';
export const isOnboarded = () => { try { return localStorage.getItem(ONBOARDED_KEY) === '1'; } catch { return false; } };
/** Addresses that open the chat (and so, on a first visit, the intro); the other pages open directly. */
export const introRoute = (hash: string) => /^(#\/?)?$/.test(hash) || hash.startsWith('#/intro');
export const markOnboarded = () => { try { localStorage.setItem(ONBOARDED_KEY, '1'); } catch { /* private mode */ } };
