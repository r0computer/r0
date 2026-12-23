// U-savefile: one way to hand a file to the browser's downloads.
// Safari asks "Allow downloads on this site?" (or shows its download sheet) and reads the blob only after the user
// answers; a link revoked after 5 s, as before, made a slow answer save nothing. The URL now lives for 2 minutes.
// The anchor is never put into the page: r0's page watch reports elements outside #app, and a detached anchor's click
// downloads in every supported browser.
export const KEEP_URL_MS = 120_000;

export function saveFile(name: string, blob: Blob): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.rel = 'noopener';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), KEEP_URL_MS);
}

/** Size for a save button: "12 KB", "3.4 MB". */
export function sizeLabel(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`;
}
