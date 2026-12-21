import { openModelsOnly } from '../../../attest/src/modelPolicy.ts';
import type { Upstream, ModelInfo, AudioModelInfo, ImageModelInfo } from './types.ts';
import { log } from '../log.ts';

/**
 * Serves demo mode until a provider key appears, then switches to the real provider automatically
 * (and back to demo if the key is removed or the provider has no attested models).
 * The key file is re-read every `pollMs`; provider models are refreshed every `refreshMs`.
 */
export class SwitchingUpstream implements Upstream {
  private current: Upstream;
  private live?: { key: string; up: Upstream & { refresh(): Promise<void> }; triedAt?: number };
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private demo: Upstream,
    private readKey: () => string | undefined,
    private makeLive: (key: string) => Upstream & { refresh(): Promise<void> },
    private opts: { refreshMs?: number; retryMs?: number; now?: () => number } = {},
  ) { this.current = demo; }

  get name() { return this.current.name; }
  get mode() { return this.current.mode; }
  /** Every route checks requests against this list, so the closed-model policy is enforced here for all upstreams. */
  models(): ModelInfo[] { return openModelsOnly(this.current.models()); }
  report(model: string, nonce: string, o?: { batch?: boolean }) { return this.current.report(model, nonce, o); }
  chat(model: string, h: Record<string, string>, env: Uint8Array) { return this.current.chat(model, h, env); }
  audioModels(): AudioModelInfo[] { return this.current.audioModels?.() ?? []; }
  imageModels(): ImageModelInfo[] { return this.current.imageModels?.() ?? []; }
  image(model: string, h: Record<string, string>, body: Uint8Array) { return this.current.image ? this.current.image(model, h, body) : Promise.resolve({ status: 404, contentType: 'application/json', body: new TextEncoder().encode('{"error":"unknown model"}') }); }
  audio(model: string, h: Record<string, string>, body: Uint8Array) { return this.current.audio ? this.current.audio(model, h, body) : Promise.resolve({ status: 404, contentType: 'application/json', body: new TextEncoder().encode('{"error":"unknown model"}') }); }
  signature(chatId: string, model: string) {
    if (!this.current.signature) return Promise.resolve({ status: 404, body: new TextEncoder().encode('{"error":"not available"}'), contentType: 'application/json' });
    return this.current.signature(chatId, model);
  }

  /** Re-reads the key, refreshes the provider when due, and picks live or demo. */
  async tick(): Promise<void> {
    const now = (this.opts.now ?? Date.now)();
    const refreshMs = this.opts.refreshMs ?? 3600_000;
    const key = this.readKey()?.trim() || undefined;
    if (!key) { this.live = undefined; return this.set(this.demo); }
    if (!this.live || this.live.key !== key) this.live = { key, up: this.makeLive(key) };
    const l = this.live;
    // U-restart: a provider that already lists recently checked models serves them while its round runs.
    if (l.up.models().length) this.set(l.up);
    // Refresh hourly when live; retry every few minutes while the provider has no attested models.
    const due = l.up.models().length ? refreshMs : (this.opts.retryMs ?? 300_000);
    if (l.triedAt === undefined || now - l.triedAt >= due) {
      l.triedAt = now;
      try { await l.up.refresh(); } catch { /* keep previous state */ }
    }
    this.set(l.up.models().length ? l.up : this.demo);
  }

  start(pollMs = 60_000) {
    this.timer = setInterval(() => { this.tick().catch(() => {}); }, pollMs);
    this.timer.unref?.();
    const round = this.tick();
    // U-restart: a list checked shortly before the restart is served already; the caller need not wait for the round.
    if (this.current === this.demo) return round;
    round.catch(() => {});
    return Promise.resolve();
  }
  stop() { if (this.timer) clearInterval(this.timer); }

  private set(u: Upstream) {
    if (u === this.current) return;
    this.current = u;
    log({ event: 'mode', mode: u.mode, provider: u.name, count: u.models().length });
  }
}
