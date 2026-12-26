// NIGHT-1y: installing r0 from Settings.
import { describe, it, expect, beforeEach } from 'vitest';
import { watchInstall, installState, installNow, onInstallChange, runsInstalled, resetInstall } from '../src/lib/installApp.ts';

const win = (o: { standalone?: boolean; ua?: string; touch?: number } = {}) => {
  const ls: Record<string, ((e: any) => void)[]> = {};
  return {
    addEventListener: (t: string, f: (e: any) => void) => { (ls[t] ??= []).push(f); },
    fire: (t: string, e: any = {}) => ls[t]?.forEach((f) => f(e)),
    matchMedia: (q: string) => ({ matches: q.includes('standalone') && !!o.standalone }),
    navigator: { userAgent: o.ua ?? 'Mozilla/5.0 (Linux; Android 15) Chrome/140', maxTouchPoints: o.touch ?? 5 },
  };
};
beforeEach(() => resetInstall());

describe('NIGHT-1y: Install r0', () => {
  it('offers the button only after the browser offered installing, and uses the prompt once', async () => {
    const w = win(); watchInstall(w as any);
    expect(installState(w as any)).toBe('none');
    let changes = 0; onInstallChange(() => changes++);
    let prompted = 0;
    w.fire('beforeinstallprompt', { prompt: async () => { prompted++; }, userChoice: Promise.resolve({ outcome: 'dismissed' }) });
    expect(installState(w as any)).toBe('can'); expect(changes).toBe(1);
    expect(await installNow()).toBe('Not installed. You can do it later from this setting or the browser menu.');
    expect(prompted).toBe(1); expect(installState(w as any)).toBe('none');
    expect(await installNow()).toMatch(/^This browser does not offer installing r0 right now/);
  });
  it('accepted, then appinstalled: installed', async () => {
    const w = win(); watchInstall(w as any);
    w.fire('beforeinstallprompt', { prompt: async () => {}, userChoice: Promise.resolve({ outcome: 'accepted' }) });
    expect(await installNow()).toBe('Installed. Open r0 from its icon from now on.');
    w.fire('appinstalled'); expect(installState(w as any)).toBe('installed');
  });
  it('a prompt that throws gives the menu hint', async () => {
    const w = win(); watchInstall(w as any);
    w.fire('beforeinstallprompt', { prompt: async () => { throw new Error('no gesture'); }, userChoice: new Promise(() => {}) });
    expect(await installNow()).toMatch(/^The browser did not show its install question/);
  });
  it('knows a running installed app, iPhones and iPads', () => {
    expect(runsInstalled(win({ standalone: true }) as any)).toBe(true);
    expect(installState(win({ standalone: true }) as any)).toBe('installed');
    expect(installState(win({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1' }) as any)).toBe('ios');
    expect(installState(win({ ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', touch: 5 }) as any)).toBe('ios');
    expect(installState(win({ ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', touch: 0 }) as any)).toBe('none');
    expect(installState({ addEventListener() {}, navigator: { standalone: true } } as any)).toBe('installed');
  });
});
