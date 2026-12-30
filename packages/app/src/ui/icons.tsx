// Thin-stroke inline SVG icons (no emoji, no icon font, no network). 16px grid, 1.5px stroke, currentColor.

const P: Record<string, string> = {
  menu: 'M2.5 5h11M2.5 11h7.5', // APP-look: two lines
  newchat: 'M9.5 3.25H3.25v9.5h9.5V6.5M7 9l6.25-6.25',
  chev: 'M4.5 6.5L8 10l3.5-3.5',
  receipt: 'M3.75 1.75h8.5v12.5l-2.1-1.4L8 14.25l-2.15-1.4-2.1 1.4zM6 5h4M6 8h4',
  camera: 'M2.25 4.75h2.6L6 3h4l1.15 1.75h2.6v8H2.25zM8 6.5a2.1 2.1 0 100 4.2 2.1 2.1 0 000-4.2z',
  smile: 'M8 2.25a5.75 5.75 0 100 11.5 5.75 5.75 0 000-11.5zM5.75 9.5a2.8 2.8 0 004.5 0M6 6.5v.4M10 6.5v.4',
  close: 'M4 4l8 8M12 4l-8 8',
  attach: 'M10.5 4.5L5.6 9.4a1.6 1.6 0 002.3 2.3l5-5a3 3 0 00-4.3-4.3L3.5 7.5a4.4 4.4 0 006.2 6.2l3.3-3.3',
  doc: 'M4 1.75h5.25L12.5 5v9.25H4zM9 1.75V5.25h3.5M6 8.5h4.5M6 11h4.5',
  send: 'M8 13V3M3.75 7.25L8 3l4.25 4.25',
  stop: 'M4.5 4.5h7v7h-7z',
  clock: 'M8 2.25a5.75 5.75 0 100 11.5 5.75 5.75 0 000-11.5zM8 5v3.25l2.25 1.5',
  check: 'M3.5 8.5l3 3 6-7',
  cross: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  alert: 'M8 3.5v5.5M8 11.5v.5',
  dash: 'M4.5 8h7',
  back: 'M10 3.5L5.5 8l4.5 4.5',
  up: 'M3.5 10L8 5.5l4.5 4.5',
  down: 'M3.5 6L8 10.5l4.5-4.5',
  plus: 'M8 3v10M3 8h10',
  device: 'M5 1.75h6v12.5H5zM7.25 11.75h1.5',
  relay: 'M2.5 5.5h10l-2.25-2.25M13.5 10.5h-10l2.25 2.25',
  gateway: 'M2.25 3.25h11.5v9.5H2.25zM2.25 6.25h11.5M4.5 4.75h.5',
  lock: 'M3.75 7.25h8.5v6.5h-8.5zM5.5 7.25V5a2.5 2.5 0 015 0v2.25M8 9.75v1.5',
  next: 'M6 3.5L10.5 8 6 12.5',
  share: 'M8 9.5V2.25M5.25 5L8 2.25 10.75 5M4.5 7.5H3.25v6.25h9.5V7.5H11.5',
  qr: 'M2.25 2.25h4.5v4.5h-4.5zM9.25 2.25h4.5v4.5h-4.5zM2.25 9.25h4.5v4.5h-4.5zM9.25 9.25h1.5M12.25 9.25v1.5M9.25 12.25h1.5v1.5M12.25 12.25h1.5v1.5',
  copy: 'M5.5 5.5h7.25v7.25H5.5zM10.5 5.5V3.25H3.25v7.25H5.5',
  redo: 'M12.75 4.5v3h-3M12.5 7.5A5 5 0 103 8.5',
  edit: 'M10.5 2.75l2.75 2.75-7.5 7.5H3v-2.75z',
  keyboard: 'M1.75 4.25h12.5v7.5H1.75zM4 6.75h.5M6.5 6.75h.5M9 6.75h.5M11.5 6.75h.5M5 9.25h6',
  dots: 'M3.5 8h.5M7.75 8h.5M12 8h.5',
  memory: 'M3.75 1.75h8.5v12.5L8 11.25l-4.25 3z',
  pin: 'M6 2.25h4M7 2.25v4L4.5 9h7L9 6.25v-4M8 9v4.75',
  folder: 'M1.75 3.75h4.5l1.5 1.5h6.5v7H1.75z',
  search: 'M7 2.75a4.25 4.25 0 100 8.5 4.25 4.25 0 000-8.5zM10.25 10.25l3.25 3.25',
  incognito: 'M2 7.5h12M4 7.5l1.25-4.25h5.5L12 7.5M5 12.25a1.75 1.75 0 100-3.5 1.75 1.75 0 000 3.5zM11 12.25a1.75 1.75 0 100-3.5 1.75 1.75 0 000 3.5zM6.75 10.5h2.5',
  wallet: 'M2.25 4.25h11.5v8.5H2.25zM2.25 6.75h11.5M10.5 9.75h1.25',
  shield: 'M8 1.75l5 2v4c0 3.2-2.2 5.5-5 6.5-2.8-1-5-3.3-5-6.5v-4z',
  compare: 'M2.25 3h5v10h-5zM8.75 3h5v10h-5z',
  mic: 'M8 1.75a2.25 2.25 0 00-2.25 2.25v4a2.25 2.25 0 004.5 0V4A2.25 2.25 0 008 1.75zM3.75 7.5a4.25 4.25 0 008.5 0M8 11.75v2.5',
  image: 'M2.25 2.75h11.5v10.5H2.25zM2.25 11l3.5-3.5 3 3 1.75-1.75 3.25 3.25M10.25 6a1 1 0 100-.01',
  speaker: 'M2.25 6h2.5L8 3.25v9.5L4.75 10h-2.5zM10.5 5.75a3 3 0 010 4.5M12.25 4a5.5 5.5 0 010 8',
  bolt: 'M9 1.75L3.5 9H8l-1 5.25L12.5 7H8z',
  github: 'M6 13.75c-2.75.8-2.75-1.3-3.9-1.6M10 14.25V12.1c0-.6-.2-1-.55-1.3 1.85-.2 3.8-.9 3.8-4.1 0-.85-.3-1.55-.8-2.1.1-.3.35-1.1-.1-2.2 0 0-.7-.2-2.25.85a7.7 7.7 0 00-4.1 0C4.45 2.2 3.75 2.4 3.75 2.4c-.45 1.1-.2 1.9-.1 2.2-.5.55-.8 1.25-.8 2.1 0 3.2 1.95 3.9 3.8 4.1-.35.3-.55.7-.6 1.3v2.15',
  x: 'M2.75 2.75h3l7.5 10.5h-3zM13 2.75L9.15 7.05M6.85 8.95L3 13.25',
  telegram: 'M14.25 2.25L1.75 7.1l3.9 1.45 1.5 4.7 2.2-2.6 3.15 2.35zM5.65 8.55l8.6-6.3',
};

export type IconName = keyof typeof P;

export function Icon({ name, size = 16, label, w = 1.5 }: { name: IconName; size?: number; label?: string; /** stroke width */ w?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width={w} stroke-linecap="round" stroke-linejoin="round"
      role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : 'true'} focusable="false" class="ico">
      <path d={P[name]} />
    </svg>
  );
}
