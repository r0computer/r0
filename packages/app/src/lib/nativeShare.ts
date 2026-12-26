// NIGHT-1q: the device's own share sheet (navigator.share), where it has one: phones above all, also some desktop
// browsers. On a phone "Copy link", switch app, paste was the only way to send a shared answer; the share sheet sends it
// to a chat in one step. The link or file goes only to the app the user picks, as with a copy and paste. Where the
// device has no share sheet nothing is shown and Copy link stays.
export type ShareResult = 'shared' | 'cancelled' | 'failed';
const nav = (): any => (globalThis as any).navigator;

/** True when this device can share a link through its own share sheet. */
export function canShareLink(url: string): boolean {
  const n = nav();
  if (typeof n?.share !== 'function') return false;
  try { return typeof n.canShare !== 'function' || n.canShare({ url }) === true; } catch { return false; }
}
/** True when this device can share this file through its share sheet (canShare must say yes for files). */
export function canShareFile(file: File | undefined): boolean {
  const n = nav();
  if (!file || typeof n?.share !== 'function' || typeof n.canShare !== 'function') return false;
  try { return n.canShare({ files: [file] }) === true; } catch { return false; }
}
async function run(data: object): Promise<ShareResult> {
  try { await nav().share(data); return 'shared'; }
  catch (e: any) { return e?.name === 'AbortError' ? 'cancelled' : 'failed'; }
}
/** Opens the share sheet for a link. Call it straight from a tap. */
export const shareLink = (url: string, title: string): Promise<ShareResult> => run({ title, url });
/** Opens the share sheet for a file. Call it straight from a tap. */
export const shareFile = (file: File, title: string): Promise<ShareResult> => run({ title, files: [file] });
/** The sentence after a share; nothing after a cancel (the user closed the sheet on purpose). */
export const shareNote = (r: ShareResult, what: 'link' | 'file'): string =>
  r === 'shared' ? '' : r === 'cancelled' ? '' : `Could not open the share sheet. ${what === 'link' ? 'Copy the link instead.' : 'Save the file instead.'}`;
