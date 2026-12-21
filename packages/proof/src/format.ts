export function ago(sec: number): string {
  const x = Math.max(0, Math.round(sec));
  if (x < 60) return 'just now';
  const m = Math.floor(x / 60), d = Math.floor(x / 86_400);
  if (m < 60) return `${m} min ago`;
  if (d < 1) return `${Math.floor(m / 60)} h ${m % 60} min ago`;
  return `${d} ${d === 1 ? 'day' : 'days'} ago`;
}
/** Same text on every device: "21 Dec 2026, 01:33 UTC". */
export function utc(sec: number): string {
  const d = new Date(sec * 1000), p = (x: number) => String(x).padStart(2, '0');
  return `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]} ${d.getUTCFullYear()}, ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}
export const short = (x: string) => (x.length > 28 ? `${x.slice(0, 14)}…${x.slice(-10)}` : x);
