# Visual system

One file holds every design decision: `packages/app/src/tokens.css`. Components in `style.css` use only its variables.
`packages/app/test/design.test.ts` fails the build if a rule below is broken.

## Rules

- Black background (`--bg: #000000`). Dark only; there is no light theme.
- One accent, green `#2fae6a`, used flat: verified state, primary buttons, focus rings. Never as a glow.
- Warning `#c9a227` (demo mode, partial checks) and error `#e5534b` (failed checks, destructive actions).
- Type: IBM Plex Sans for text, IBM Plex Mono for the wordmark, hashes, keys and numbers.
  Fonts are self-hosted from `/fonts` (latin subset, weights 400/500/600 sans, 400/500 mono). No third-party font requests.
- Borders are 1px (`--bw`). Radius 6px, 10px for large surfaces.
- No gradients, no box/text/drop shadows, no emojis. Icons are inline SVG in `src/ui/icons.tsx` (16px grid, 1.5px stroke, `currentColor`).
- Fields: every text field and select starts from one base look in `style.css` (`--surface`, 1px `--line-strong`
  border, 6px radius, Plex, green focus ring), set with `:where()` so a screen's own rule always wins. The browser
  audit (`tests/browser/_audit.mjs`) fails on any visible field that still shows the browser's own grey box or font.
- Motion is short (120/200 ms) and disabled under `prefers-reduced-motion`.
- Colours appear only in `tokens.css` (the test rejects hex or rgb literals elsewhere).

## Tokens

| Token | Value | Use |
|---|---|---|
| `--bg` | `#000000` | page |
| `--surface` / `--surface-2` | `#0a0a0a` / `#121212` | inputs, sheets / hover, selected |
| `--line` / `--line-strong` | `#232323` / `#3a3a3a` | borders |
| `--fg` / `--fg-strong` / `--mut` | `#e6e6e6` / `#ffffff` / `#8c8c8c` | text |
| `--accent` / `--accent-fg` / `--accent-dim` | `#2fae6a` / `#000000` / `#12301f` | verified, primary |
| `--warn` / `--bad` | `#c9a227` / `#e5534b` | states |
| `--font-sans` / `--font-mono` | IBM Plex Sans / IBM Plex Mono | type |

## Screens

Screenshots of every screen at mobile (390x844) and desktop (1280x820): `~/work/site/shots/app/`.
Regenerate against a local demo build with `node tests/browser/shots.mjs <url> <outDir>`.

## Licences

IBM Plex fonts: SIL Open Font License 1.1, shipped next to the font files (`/fonts/OFL-plex-*.txt`).

## Accessibility

- Contrast: every text/background token pair meets WCAG AA 4.5:1 (`test/contrast.test.ts`, computed from `tokens.css`).
- `tests/browser/a11y.mjs` audits 38 screen states at 360px, 390px and 1280px: accessible names for every control, `lang`, one `h1`, labelled modal dialogs, unique ids, no positive tabindex, no horizontal overflow, focus trapped inside dialogs and the mobile drawer.
- Every browser test can run in WebKit (`R0_BROWSER=webkit`, `R0_DEVICE=iphone`; `scripts/webkit-tests.sh` runs the set). WebKit runs need the system libraries unpacked in `~/work/vendor/webkit-deps` (no root) and launch through `scripts/webkit-run.sh`.
- Dialogs move focus in on open, trap Tab, close on Esc and give focus back. A polite live region announces "Answering", "Answer complete", "Answer stopped" or the error, not every token.
- Touch targets are at least 44px on coarse pointers. Motion is disabled under `prefers-reduced-motion`.
- Forced colors (Windows High Contrast): one `@media (forced-colors: active)` block at the end of `style.css` marks focus in menus, highlighted list rows, the current model, toggles that are on, the intro step and the usage bars with system colours (`Highlight`, `CanvasText`, `GrayText`), because the browser drops the backgrounds that show them otherwise. `tests/browser/forcedcolors.mjs` checks them with forced colors on (Chromium); `R0_SHOT_FORCED=1` makes `shots.mjs` take every screen that way.
- Keyboard: see the shortcuts sheet (`?`), driven by `src/lib/shortcuts.ts`.
- Keyboard only: `tests/browser/keyboard.mjs` walks the first visit with no mouse (intro, setup, first message, model picker, verification sheet, receipt) in Chromium and WebKit. Each screen starts with focus on its heading or, in the chat, the message box (never on the page body); sheets take focus and give it back on Escape; in the model picker Home, End, Page Up and Page Down move the highlight, which stays in view while rows grow as checks finish. Focus code renders `tabindex`, never sets it by hand, or the page watch reports it as an outside change.
- Right-to-left text: every answer block (paragraph, heading, list, quote, table) takes the direction of its first strong letter (`src/lib/bidi.ts`, code and formulas skipped); code blocks, inline code and formulas are left-to-right islands; the message box and the user's bubble use `dir="auto"` + `unicode-bidi: plaintext` (direction per line); chat titles and search use `dir="auto"`. Spacing in answers uses logical properties (`padding-inline-start`, `border-inline-start`). Test: `tests/browser/rtl.mjs`.
