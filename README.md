# Notaloy

A small macOS quick-note app. A hotkey opens a floating window with one Markdown note, and Esc hides it again. While it is hidden, it uses about 10 MB of memory.

**Experimental.** It opens a single note, and it is written in Blood, a language that is itself early pre-alpha.

| Dark | Light |
|---|---|
| ![Notaloy in dark mode](docs/images/dark-plain.png) | ![Notaloy in light mode](docs/images/light-plain.png) |

## What it does

- Ctrl+Option+N shows and hides the window from any app. Esc hides it.
- The note is a plain file, `~/Notes/scratch.md`. Notaloy makes it when you first type something, and touches no other file there.
- Markdown marks disappear when the cursor leaves the line, and come back when it returns. The file always keeps them.
- A click on a checkbox changes `[ ]` to `[x]`. Command and a click open an http or https link.
- It saves half a second after the last key, when it hides and when it quits.

> [!WARNING]
> Do not edit `scratch.md` in another app while Notaloy runs. Notaloy does not notice the change yet and can overwrite it.

The icons for a new note and the note list do nothing yet. The [plan](docs/plans/0002-plan-notaloy-blood-v1-2026-12-29.md) lists what comes next.

## Build

You need a Mac with Apple silicon, macOS 15 or later, the Xcode Command Line Tools (`xcode-select --install`) and [Blood](https://github.com/anomalyco/blood) 0.0.25:

```sh
curl -fsSLO https://github.com/anomalyco/blood/raw/HEAD/tools/install/install.sh &&
  sh install.sh --version 0.0.25
```

Then build and start the app:

```sh
git clone https://github.com/mimukit/notaloy && cd notaloy
scripts/build.sh
open build/Notaloy.app
```

The build has only an ad-hoc signature, for use on your own Mac. There is no download.

| Option | Effect |
|---|---|
| `--notes DIR` | Use another folder than `~/Notes` |
| `--key N` | Another letter for the hotkey: N, M, J, K, B or H |
| `--no-rest` | Never restart to give memory back |
| `--rest-after SECONDS` | Rest after this time instead of 60 seconds |

Pass them with `open -n build/Notaloy.app --args --key M`.

## Web app

[web/](web/README.md) has a web app for the same kind of notes, on Cloudflare Workers. Its [guide](web/README.md#set-up-your-own-copy) shows how to set up your own copy, with a deploy button or on the command line. The Mac app does not use it yet.

## Why it uses little memory

The low number comes from a restart, not from Blood. An AppKit window keeps its text layout and graphics memory after it is hidden. So Notaloy waits 60 seconds, saves the note and starts itself again without a window. The new process has only the hotkey and the menu bar icon. The next summon makes a new window and puts the text, the cursor and the scroll position back.

This has a price. The first summon after a rest takes longer, and the undo history is gone.

The text view is Apple's NSTextView. Blood decides what each part of the text is, when to save and when to rest. Objective-C calls AppKit and draws.

## Measurements

Physical footprint, the value behind "Memory" in Activity Monitor. Medians of 3 runs on a MacBook Air with M2 and 8 GB, macOS 27.3, on 2026-12-29:

| State | With rest | `--no-rest` |
|---|---:|---:|
| Window open | 34.98 MB | 34.72 MB |
| Hidden for 30 seconds | 35.70 MB | 35.77 MB |
| Hidden for 5 minutes | **9.85 MB** | 35.67 MB |

The window appears 33 ms after the hotkey when it was hidden for a short time, and 170 ms after a rest. After 5 minutes of rest, one of three summons took 453 ms.

These numbers come from the design test, before the code moved into this repository. **The full measurement of this code is still open.** They also come from one Mac, a note below 1 KB and simulated typing. The [method and all data](docs/perf/README.md) are in the repository.

## Test

```sh
(cd web && pnpm install && pnpm exec playwright install chromium)    # once
scripts/test.sh --unit    # some seconds, no windows
scripts/test.sh           # about 3 minutes, opens windows
scripts/measure.sh        # about 20 minutes, opens windows
```

[docs/qa/manual-checks.md](docs/qa/manual-checks.md) lists what a person has to check. [AGENTS.md](AGENTS.md) explains the code.

## Credits

[Bloodcast](https://github.com/ChloeVPin/Bloodcast) had the idea of a restart without a window, and [fullbleed](https://github.com/afomera/fullbleed) showed how to use an NSTextView from Blood. No code is copied from them.

## Licence

[MIT](LICENSE)
