# Visual system

One file holds every design decision: `packages/app/src/tokens.css`. Components in `style.css` use only its variables.
`packages/app/test/design.test.ts` fails the build if a rule below is broken.

## Rules

- Black background (`--bg: #000000`). Dark only; there is no light theme.
- Green `#2fae6a` means "checked on this device" and nothing else: the line's dot, a good receipt, a check that passed.
  No green buttons, no green focus. Focus rings are `--focus` (`#dcdad2`). White (`--primary`) is the one thing to
  press: Send when there is something to send, the main button of a sheet.
- Warning `#c9a227` (demo mode, partial checks) and error `#e5534b` (failed checks, destructive actions).
- Type: IBM Plex Sans in 400 and 500 only; IBM Plex Mono only for hashes, keys and addresses. Phone text 17/1.5,
  headline 38/1.13 at -0.022em, desktop headline 56. Fonts are self-hosted from `/fonts`. No third-party font requests.
- Surfaces instead of frames (APP-look): page `#000000`, side column `--side`, message box `--box`, sheets and notices
  `--sheet`, own message `--own`, buttons and tiles on them `--tile` / `--tile-2`. No borders and no dividing lines on
  the chat screens; space makes the groups. Text fields keep a 1px border (`--bw`), because a field has to be seen.
  Warnings that guard a secret or a risk keep their `--warn` edge.
- Corners: box and sheets 28px (`--r-box`), side panel and receipt column 24 (`--r-panel`), own message 22 (`--r-own`),
  tiles and cards 18 (`--radius-lg`), rows, notices and fields 12 to 14 (`--radius`); icon buttons are round.
- Every control is at least 44px. Grey text is `--mut` on the page and `--mut-s` on a surface (4.5:1 or more).
- No gradients, no text/drop shadows, no emojis; the only box-shadow is a 1px inset hairline in a token colour (the inner line of controls in black windows). Windows (sheets, menus, model list, plus menu, Credits, Settings, receipt column, status cards) are black (`--win`) with a thin line (`--win-line`), not grey. Icons are inline SVG in `src/ui/icons.tsx` (`currentColor`).
- Fields: every text field and select starts from one base look in `style.css`, set with `:where()` so a screen's own
  rule always wins; `look.css` gives them the new surfaces. The browser audit (`tests/browser/_audit.mjs`) fails on any
  visible field that still shows the browser's own grey box or font.
- `look.css` (loaded after `style.css`) holds the new look; `test/design.test.ts` checks the rules above that a file can show.
- Motion is short and only where something changes: the robot and headline fade in .15 s, the line moves into the bar in .35 s, sheets .2 s. Nothing moves by itself; under `prefers-reduced-motion` nothing moves.
- Colours appear only in `tokens.css` (the test rejects hex or rgb literals elsewhere).

## Tokens

| Token | Value | Use |
|---|---|---|
| `--bg` | `#000000` | page |
| `--surface` / `--surface-2` | `#151515` / `#1b1b1b` | cards, fields / hover, selected |
| `--side` / `--box` / `--sheet` / `--own` | `#0b0b0b` / `#111111` / `#151515` / `#181818` | side column, message box, sheets and notices, own message |
| `--tile` / `--tile-2` | `#1b1b1b` / `#212121` | buttons and tiles on a surface |
| `--line` / `--line-strong` | `#232323` / `#3a3a3a` | field borders |
| `--fg` / `--fg-strong` / `--mut` / `--mut-s` | `#e9e9e9` / `#ffffff` / `#8f8f8f` / `#9a9a9a` | text, grey on the page, grey on a surface |
| `--primary` / `--primary-fg` | `#ffffff` / `#000000` | the one thing to press |
| `--rule` / `--focus` | `#dcdad2` | the big line, focus rings |
| `--accent` / `--ok` | `#2fae6a` | checked on this device |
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
