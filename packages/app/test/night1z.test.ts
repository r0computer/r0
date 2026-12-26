// NIGHT-1z: the installed app keeps one identity and one window.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const m = JSON.parse(fs.readFileSync(path.join(__dirname, '../public/manifest.webmanifest'), 'utf8'));
describe('NIGHT-1z: manifest identity and launch', () => {
  it('has a fixed id equal to today\'s start_url, so installs keep their identity if start_url ever changes', () => {
    expect(m.id).toBe('/'); expect(m.start_url).toBe('/');
  });
  it('an r0 link or the icon goes to the open r0 window instead of a second one', () => {
    expect(m.launch_handler).toEqual({ client_mode: ['navigate-existing', 'auto'] });
  });
  it('the share target stays inside the scope', () => {
    expect(m.share_target.action.startsWith(m.scope)).toBe(true);
  });
});
