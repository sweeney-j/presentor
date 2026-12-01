# Presentor

A live presentation runtime for delivering technical demos where interactive web applications (`Target App`s) run as persistent `Session`s directly alongside narrative HTML `Scene`s inside an Electron `Stage`.

## Prerequisites

- Node.js 22+
- `pnpm`

## Setup & Build

```bash
pnpm install
pnpm build
```

> **Note:** On first install, if `pnpm` blocks Electron's postinstall script, run `node node_modules/electron/install.js` to download the Electron binary.

## Starting Presentor

### Presentation Mode

Runs mandatory `Preflight` checks (one-shot verification script, managed background services, and `Session` HTTP readiness) in a windowed gate, then unlocks the `Stage` in windowed mode (enter chromeless full screen anytime via `F`, `Cmd+K` → `Enter Full Screen`, or the macOS green window button):

```bash
pnpm exec presentor <deck-dir>
```

For example, with the included tracer fixture:

```bash
pnpm exec presentor ./tests/fixtures/tracer-deck
```

### Authoring Dev Mode

Skips `Preflight` on startup, launches windowed, and hot-reloads `Scene` HTML/CSS/JS edits in place without reloading live `Session`s:

```bash
pnpm exec presentor dev <deck-dir>
```

To also run `Preflight` on startup in dev mode:

```bash
pnpm exec presentor dev --preflight <deck-dir>
```

### Launching Electron Directly

You can also launch the Electron app directly (omitting `--deck` opens a directory picker for your `Deck`):

```bash
pnpm exec electron dist/electron/main.js
# or
pnpm exec electron dist/electron/main.js --deck <deck-dir> [--mode dev]
```

### CLI Options

| Flag | Description |
| --- | --- |
| `dev` / `--mode dev` | Launch in authoring dev mode (skips `Preflight`, starts windowed, enables hot-reload) |
| `--deck <dir>` | Path to the `Deck` directory containing `deck.json` |
| `--windowed`, `--no-fullscreen` | Accepted for compatibility (Presentor always starts windowed by default) |
| `--preflight`, `--run-preflight` | Run `Preflight` on startup in `dev` mode |
| `--keybindings <path>` | Override the user `keybindings.json` file path |

### Windowed vs. Full-Screen Delivery

- **Windowed mode** (default on launch for `Preflight`, `present` mode, `dev` mode, or after exiting full screen) renders a thin draggable header bar above the `Preflight` / `Stage` viewport displaying the active `Deck` title and a top-right Settings icon, keeping window controls clear of `Scene` content.
- **Full-screen delivery** (entered on demand via the macOS green window button, `F`, or `Cmd+K` → `Enter Full Screen`) collapses the header bar completely so the `Stage` occupies the entire screen edge-to-edge and remains chromeless.

## Default Controls

- **Stage Focus** (when interacting with the `Deck`, not inside a `Session`):
  - `ArrowRight` / `Space`: Step forward
  - `ArrowLeft`: Step back
  - `Z`: Navigation undo
  - `Shift+ArrowRight` / `Shift+ArrowLeft`: Next / previous `Bookmark`
  - `F`: Toggle full screen
- **Global** (active even when keyboard focus is inside a `Session`):
  - `Cmd+K`: Open Presenter Command Palette (jump to `Scene`/`Bookmark`, `Reset Session`, Enter/Exit Full Screen, Presenter View, Keybinding Settings)
  - `Cmd+Escape`: Disengage `Session` focus and return to `Stage` focus
  - `Ctrl+ArrowRight` / `Ctrl+ArrowLeft`: Force step forward / back

## Development & Testing

```bash
pnpm typecheck   # TypeScript type-checking
pnpm test        # Unit & PresentorRuntime integration tests (Vitest)
pnpm test:e2e    # Electron end-to-end tests (Playwright; prefix with `xvfb-run -a` on headless Linux)
```
