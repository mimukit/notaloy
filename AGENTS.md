# Notes for agents

Notaloy is a macOS quick-note app. Blood 0.0.25 holds the logic, and a thin Objective-C layer holds AppKit. The plan is `docs/plans/0002-plan-notaloy-blood-v1-2026-12-29.md`.

## Commands

| Task | Command |
|---|---|
| Build the app | `scripts/build.sh` writes `build/Notaloy.app` |
| Unit tests and linter, some seconds, no windows | `scripts/test.sh --unit` |
| All tests and checks, about 3 minutes, opens windows | `scripts/test.sh` |
| Measure, about 20 minutes, opens windows | `scripts/measure.sh` |

Blood is young and changes often. Read `blood guide` and `blood show --docs NAME` and do not guess its syntax.

## Memory limit

The app must stay at or below 15 MB physical footprint after 5 minutes hidden, with the release build. Measure before a merge that changes what runs at the start. Whatever `nt_start` or a rested process makes, it keeps all day: one menu cost more than 1 MB there. Make it with the window instead.

## Architecture

| File | Job |
|---|---|
| `src/main.blood` | Start, and the loop over events |
| `src/app.blood` | The state, and what each event does to it |
| `src/rest.blood` | When and how the app restarts to give memory back |
| `src/store.blood` | The only code that reads and writes notes |
| `src/markdown.blood` | What each paragraph and each character is. Pure |
| `src/options.blood`, `src/keys.blood` | Command line, and every key binding |
| `src/bridge.blood`, `native/bridge.h` | The two sides of the bridge, with its rules |
| `native/app.m`, `status.m`, `restart.m` | Event queue and hotkey, menu bar item, restart |
| `native/window.m`, `editor.m`, `layout.m` | Panel, text view, hidden marks and drawing |
| `native/theme.m` | Every colour, font and distance |
| `tests/control.m` | Simulated input and the trace, only in the test build |

- Decisions go into Blood. Objective-C calls AppKit and draws.
- The app logic uses the `Desktop` service and never `Native`, so that tests can replace AppKit.
- The app blocks on the event loop. It never polls.
- The text view never changes the note by itself. Hiding a mark is only visual.
- Do not add Blood's `ui` package, a web view, SwiftUI or a third-party package.
- Set text attributes only where they change. Setting the same ones again makes TextKit lay out the text many times over.
- Do not change attributes while an input method composes.
- The approved look is in `docs/images/`. `tests/check_look.py` fails on any changed pixel. Replace the images only when the owner approves a new look.

## Safety and privacy

- This repository is public. Do not commit personal paths, real notes, typed text, raw logs or signing files.
- Never write text of a note to a log, also not in the test build.
- Tests never use `~/Notes`. They pass `--notes` with a folder below `.build/`.
- A save goes to a temporary file and then a rename. When it fails, keep the text, stop the rest and tell the user.
- Until conflict copies exist, the app overwrites a change that another program makes to the open note.

## Docs artifact naming

- An artifact under `docs/<type>/` (a plan, a QA plan, a review, research) is named `NNNN-<type>-<slug>-YYYY-MM-DD.md`.
- `NNNN` is a four-digit serial, per directory, assigned in creation order and never reused. To get it, take the highest serial in that directory across this worktree, every other worktree that `git worktree list` names, and `origin/<default branch>` (`git ls-tree --name-only origin/<base> <dir>` after `git fetch origin <base>`), and add one. Scan all three, because parallel worktrees otherwise take the same serial. Skip a source that fails, such as no remote, and without git list the directory only. An empty directory starts at `0001`.
- `YYYY-MM-DD` is the creation date. The whole name stays fixed after edits.
- An ADR uses its decision number as the serial: `docs/adr/NNNN-adr-<slug>-YYYY-MM-DD.md`.
- Reader-facing pages (`docs/wiki/`, how-to guides, runbooks) stay unnumbered.
