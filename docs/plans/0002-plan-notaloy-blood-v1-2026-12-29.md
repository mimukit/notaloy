# Plan: Notaloy v1 on Blood

This plan replaces [0001](0001-plan-notaloy-mvp-2026-10-29.md). Two tests on 2026-12-29 showed that a Blood app with an AppKit text view meets a much lower memory limit than plan 0001 aimed for. The reports are in [`docs/perf/`](../perf/README.md).

## Goal

The owner uses Notaloy as their only quick-note app on macOS, and it stays at or below 15 MB while it is hidden.

## Decisions

| Decision | Resolution |
|---|---|
| Logic | Blood 0.0.25, pinned in `package.blood` |
| Window and text | Thin Objective-C for AppKit, with NSTextView on TextKit 1 |
| Left out | Blood's `ui` package, web views, SwiftUI and third-party packages |
| Platform | macOS 15 or later on Apple silicon. Windows and Linux are out of v1 |
| Rest mode | 60 seconds after hiding, save and restart without a window |
| Memory limit | 15 MB physical footprint after 5 minutes hidden. The median on 2026-12-29 is 9.85 MB |
| Open window | No limit. The median on 2026-12-29 is 34.98 MB |
| Licence | MIT |

## Kept from plan 0001

These decisions do not depend on the stack. Not all of them are built yet.

| Decision | State |
|---|---|
| One plain `.md` file for each note, in one folder, `~/Notes` by default | Built, for the single note `scratch.md` |
| Save to a temporary file, then rename it | Built |
| An unchanged note stays byte-identical on disk | Built |
| Marks show when the cursor is on their line | Built |
| One window, and the note changes inside it | Built, with one note |
| Accessory app with a menu bar icon and no Dock icon | Built |
| Solid background without blur | Built |
| `phys_footprint` as the memory measure, never RSS, and only with a release build | Built |
| File names: lowercase slug of the title, `untitled` for an empty title, ` 2` on a clash. Rename on hide or note change, never while typing, and never when another program wrote the file | With multiple notes |
| Conflict copy `<name> (conflict YYYY-MM-DD HHMM).md` when another program changed the note | With multiple notes |
| Watch the folder and reload a note that is not dirty | With multiple notes |
| Delete moves the file to the Trash | With multiple notes |
| Front matter with `created` and `pinned` only, and unknown keys are kept | With multiple notes |
| Search: titles in memory, bodies from disk, no index | With search |
| Keyboard model: ⌘N, ⌘P, ⌘K, ⌘0 to ⌘9, ⌘[ and ⌘], and the formatting keys | With multiple notes and later |

## Conflicts with plan 0001

The owner decided the first four on 2026-12-29. The others follow from the approved app or from the owner's instructions for this plan.

| Plan 0001 | v1 |
|---|---|
| Losing focus hides the window | The window stays open until Esc, the hotkey or the close button |
| Fixed window size | Resizable, from 380x260 |
| A conflict copy protects an external edit | Not yet. **Until then, Notaloy overwrites a change that another program makes to `scratch.md` while the note is loaded.** This comes with multiple notes |
| No licence | MIT |
| Hotkey ⌥N | ⌃⌥N |
| The app never closes the window | The app restarts without a window after 60 seconds hidden. This is what gives the memory back |
| After 10 minutes hidden, drop the editor and the text | Replaced by the restart |
| Hidden goal of 40 MB, open limit of 80 MB | 15 MB hidden, no limit for the open window |
| The first line is the title | The first heading, or else the first line with text |
| Menu bar items New Note, Open Notes Folder and Quit | Show or Hide, and Quit. The other two come with multiple notes |
| Folder and hotkey in a TOML file | Fixed values and command-line options. Settings come after v1 |
| Rust workspace, GPUI and its crates, the editor spike and the devaloy build loop | No longer apply |
| Commit to `main` | Branches and pull requests |

## Scope of v1

1. This import: one note, a clean code base, tests and measurements.
2. Multiple notes: file names, new note, Trash, folder watch and conflict copies.
3. Note list.
4. Search.

Settings, themes and sync come after v1.

## Rules for each step

- Measure the 5-minute hidden state with a release build before a merge. Stop if the median is above 15 MB.
- The look changes only when the owner asks for it.
- Tests never use `~/Notes`.

## Risks

- Blood is early pre-alpha and breaks code between versions. The version stays pinned, and an upgrade gets its own branch.
- The low memory depends on the restart. Without it, the app keeps about 36 MB while hidden.
- The undo history is lost at each rest.
- The checkboxes have no VoiceOver support.
