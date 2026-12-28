> [Plan 0002](0002-plan-notaloy-blood-v1-2026-12-29.md) replaces this plan.

# Plan: Notaloy MVP

Grilled: 2026-10-29

## Context

Notaloy is a keyboard-driven quick-note app with Raycast Notes behaviour and Bear-level polish. It stays open all day, so its idle memory must stay very low. Raycast Notes is a React editor in a web view, and Raycast v2 reports 350 to 450 MB for the whole app. No app combines a floating, hotkey-first window with native Markdown editing and plain `.md` files on disk. Lettera (Bear team, beta since 2026-06-18) is the closest competitor, and it has no documented hotkey or floating window.

Sources: `ideas/topics/notaloy/IDEA.md`, `NOTES.md`, research reports 0001 (stack) and 0002 (GPUI libraries), all dated 2026-10-29.

The MVP is for one user: the owner, who runs an unsigned local build on their Mac every day. It has no installer, no notarization and no updater.

Goal: the owner uses Notaloy as their only quick-note app for two weeks, and it never becomes the memory problem that Raycast is.

Target: `phys_footprint` of 80 MB or less when open, and of the Phase 1 hidden value plus 10 MB or less when hidden, with a hidden goal of 40 MB. Both are measured on the owner's Mac, with the release build and the fixture note, under the protocol in `docs/perf/README.md` from Phase 0. Phase 1 replaces this sentence's hidden figure with the number in MB. Basis: the 26 MB GPUI hello world from report 0001, and the 0001 estimate of 25 to 45 MB hidden and 45 to 100 MB open for a GPUI note app.

The two-week daily-use goal is `measured after release`, because no build can check it.

## Design decisions (settled)

| Decision | Resolution |
|----------|-----------|
| Stack | Rust, GPUI through GPUI Kit, `gpui-kit = "=0.8.1"` pinned exactly. It carries `gpui-pre` 0.3.10. AppKit is out because Windows and Linux follow. GPUIX is out for its 80 MB idle and missing window kinds. |
| GPUI Kit upgrades | No upgrade during the MVP unless a needed fix forces one. An upgrade goes on its own branch. |
| MVP platform | macOS 15 or later only. Windows and Linux get their own plans after the MVP. |
| Audience and shipping | The owner only. Unsigned release build, run from `target/release` or a local `.app` bundle. |
| Editor | First candidate is `wabzqem/gpui-kit-markdown-editor`. Fallback is a source-mode editor on GPUI Kit's code `Editor` with tree-sitter Markdown. Phase 1 picks one with fixed criteria. |
| Editor crate pin | A git dependency pinned to one upstream commit. A needed patch goes into a copy in `vendor/` through `[patch]`. A GitHub fork comes when the owner creates the GitHub repo. |
| Editor boundary | The app talks to the editor only through GPUI Kit's `editor_host` API and one thin `NoteEditor` adapter in the app crate. A swap to the fallback touches that adapter and nothing in the core. |
| Round-trip rule | Hard gate. An unchanged note saves byte-identical. An edit changes only the edited block. This holds for the editor and for the core store. |
| Syntax display | Show syntax when the caret enters the element (Bear 2). If the chosen editor cannot, hide it fully (Raycast). Dim (iA Writer) applies only if the fallback editor wins. |
| Window model | One note at a time, Raycast style. One fixed-width, fixed-height `WindowKind::PopUp` panel. ⌘P opens a search list inside the same panel. One window only, the note swaps inside it. |
| Window lifetime | The app never closes the window. Hide uses `orderOut`, so every summon is warm. After 10 minutes hidden (a config value), the app drops the editor entity and the note text, and keeps the window. |
| Background | Solid background in the MVP. No blur, because `Blurred` broke on macOS 27. |
| App presence | Accessory app with no Dock icon, set through objc2 before GPUI starts (Zed PR #64866 is still open). A menu bar icon through the `tray-icon` crate. A global hotkey through `global-hotkey` 0.9, default ⌥N. |
| Storage | One `.md` file per note in one folder. Default `~/Notes`, created on first launch. Folder and hotkey are in a TOML config file. YAML front matter holds `created` and `pinned` only, and keeps unknown keys. The first line is the title. A write goes to a temp file and then a rename. |
| File names | Lowercase kebab-case slug of the title, `untitled` for an empty title, and ` 2`, ` 3` added on a clash. When the panel hides or the note changes, the app renames the file if the title changed. It never renames during typing, and it never renames a file that another process wrote since our last read. |
| External edits | Watch the folder with the `notify` crate (FSEvents backend). Reload a note that changed on disk when it is not dirty. On a dirty note, write our text to `<name> (conflict YYYY-MM-DD HHMM).md`, then load their text. |
| Delete | Move the file to the system Trash with the `trash` crate. No in-app "Recently Deleted" in the MVP. |
| Search | Titles and first lines stay in memory. A ⌘P query also scans the bodies from disk on demand. No SQLite FTS5 in the MVP, so no index and no body text on the heap. |
| Settings | The TOML config file only. No settings window in the MVP. |
| Spell check | Out of the MVP. It is the first item after the MVP. |
| Crate layout | A Cargo workspace with two crates. `notaloy-core` has no GPUI dependency: note model, front matter, folder scan, save, rename, watch, search. `notaloy-app` holds the GPUI shell, the platform glue and the editor adapter. The core can later sit under a mobile app through UniFFI. |
| Footprint measure | `phys_footprint` from `footprint <pid>` and `vmmap --summary`, never RSS. Release build only. The protocol is written in Phase 0. |
| Tests | `notaloy-core` has unit and fixture tests with `cargo test`, beside the source, run on devaloy. The GUI has no automated tests in the MVP. The owner runs a written check list on the Mac per phase, saved under `docs/qa/`. |
| Build loop | The agent writes code on devaloy (headless Linux) and builds and tests `notaloy-core` only, because GPUI needs Linux system libraries this box does not have. The Mac clones `devaloy:/home/dev/projects/notaloy` over Tailscale SSH, pulls, and builds and runs the app. No CI in the MVP. |
| Commits | Approved 2026-10-29: build runs commit to `main` in this repo. When the owner adds a GitHub remote, build runs also push `main` to it. Until then, commits exist only on devaloy and the Mac clone. |
| devaloy change | Approved 2026-10-29: Phase 0 adds Rust to `bootstrap-toolchain.sh` in the devaloy repo on a branch and opens a PR. The owner merges it and runs `devaloy update`. |
| Phase order | Phase 3 has no editor dependency, so an unattended run can take it while the owner does Phases 1 and 2 on the Mac. |
| Wayland direction | Applies in the later Linux plan, not the MVP. The app ships a `notaloy toggle` command that signals the running instance. On Wayland the user binds that command to a desktop shortcut, and the app also asks the xdg portal GlobalShortcuts API when the portal exists. On Wayland the window is a normal window, with no always-on-top. `LayerShell` is an option only where the compositor supports it. X11 uses `global-hotkey`. |

## Approach

The MVP is a spike-gated build. Phase 1 proves or rejects the editor crate on the real Mac before any product code exists. Phase 2 fixes the look. Phases 3 to 6 build the app on the chosen editor. Phase 7 measures the footprint and tunes it to the target.

Rejected approaches:

- **Source mode from day one.** It is the smallest risk and it dims syntax like iA Writer, but it gives up the Raycast feel before a test proves that the block editor fails. It stays as the fallback.
- **Own block editor on GPUI's text input API.** Full control, but the closed GPUI Kit PR #3566 was about 17,000 lines. That is months of work before the first note.

The repo starts empty. Nothing exists to reuse in this repo. The plan reuses these external parts: GPUI Kit components (list, popover, kbd, tooltip, input), GPUI actions and keymaps, `global-hotkey`, `tray-icon`, `notify`, `trash`, `pulldown-cmark` (if the core needs to parse Markdown), and the editor crate.

### Phase 0: Toolchain and measure harness

Attended: the owner merges the devaloy PR, runs `devaloy update`, and clones the repo on the Mac.

Tasks:

- Add a Rust toolchain (1.92 or later, as GPUI Kit requires) through mise to `bootstrap-toolchain.sh` in the devaloy repo, on a branch, and open a PR. This box has no `cargo` now.
- Add a `README.md` stub and a `.gitignore` for `target/` and `spike/`.
- Write `scripts/footprint.sh`. It takes the app name, prints `phys_footprint` from `footprint` and the summary from `vmmap --summary`, and appends one dated line to `docs/perf/footprint.csv`.
- Write the protocol to `docs/perf/README.md`: release build, a clean launch, open the fixture note, wait 5 minutes and measure "open", hide, wait 5 minutes and measure "hidden", then a 4-hour soak hidden with a check every hour.
- Write the Mac setup to `docs/qa/mac-setup.md`: clone `devaloy:/home/dev/projects/notaloy` over SSH, install Rust, build.

Done when: `cargo --version` prints 1.92 or later on devaloy, `bash -n scripts/footprint.sh` passes, and `git -C <clone> log -1` on the Mac shows the same commit as devaloy `main`.

### Phase 1: Editor spike on the Mac

Attended: the owner runs the spike on their Mac, types the IME tests and records the results.

Use `prototypekit`. The spike code is throwaway and gets deleted after the decision. It lives in `spike/` on a `spike/editor` branch and never merges.

Tasks:

- Resolve the dependency first. The editor crate pins `gpui-kit` 0.8.0 and this plan pins `=0.8.1`. Check if Cargo resolves both. If it does not, patch the crate in `vendor/` and record the size of the patch.
- Build a single `PopUp` panel with the editor and one fixture note. The fixture is about 2,000 lines and holds every MVP block type, Japanese and Chinese text, emoji and a long line.
- Build the same panel with the fallback source-mode editor, so both get the same tests.
- Run this check list on both editors and record pass or fail per row in the spike report:
  1. Japanese (Kotoeri romaji) and Chinese (Pinyin) composition: marked text shows inline, the candidate window sits at the caret, the commit inserts the right text. Twenty compositions with no panic.
  2. Dead keys and accents (⌥E then E), and the emoji picker (⌃⌘Space).
  3. Typing latency on the fixture note: no visible lag, and a logged per-keystroke time of 16 ms or less at p95.
  4. Round trip: open the fixture, make no edit, save. The file on disk is byte-identical.
  5. Round trip with edits: edit one line. Only that block changes in `git diff`.
  6. Undo and redo, copy and paste of plain text, ⌘A, arrow keys and selection across blocks.
  7. List continuation on Enter, checkbox click toggles `[ ]` and `[x]` in the file.
  8. Footprint of the panel, hidden 5 minutes and open 5 minutes, with the protocol in `docs/perf/README.md`.
- Record what each editor does with syntax. Check if the crate can show syntax when the caret enters an element. If it cannot, check if it hides syntax fully.
- Write the spike report to `docs/research/0001-research-editor-spike-YYYY-MM-DD.md`.
- Write the measured hidden value plus 10 MB into the Target line in Context and into the Phase 7 `Done when`.

Decision rule: the crate wins if rows 1, 4, 5 and 8 pass, and every other row passes or has a fix estimated at 2 days or less. A row 4 or 5 fail that a fix in `vendor/` can clear in 2 days or less counts as a pass after the fix. Otherwise the fallback wins. A fail of row 1 on both editors stops the plan, and the owner decides what comes next.

Done when: the spike report exists, it names the chosen editor and the syntax display mode, it holds the measured hidden and open footprint, the Target line holds a hidden number in MB, and `spike/` is not on `main`.

### Phase 2: Visual reference

Attended: the owner approves the visual reference.

Tasks:

- Collect the six Raycast Notes and Bear 1 screenshots from the idea capture into `docs/design/reference/`.
- Use `uikit` to mock the four MVP states as images: the empty note, a styled note, the ⌘P list, the ⌘K action panel.
- Write the house rules into `DESIGN.md` with `designkit`: fixed panel width and height, type scale, solid background colours for light and dark, follow the system appearance.

Done when: the owner approves the mockups, and `DESIGN.md` records the approval date.

### Phase 3: Core note store

Tasks:

- Create the Cargo workspace with `notaloy-core` and an empty `notaloy-app`.
- Note model: path, title from the first line, `created`, `pinned`, body.
- Front matter read and write that keeps unknown keys and keeps the body bytes as they are.
- Folder scan into a list of note summaries (path, title, first line, pinned, modified time).
- Atomic save (temp file, then rename) and a debounced autosave call for the app.
- File names: slug from the title, `untitled` for an empty title, ` 2` on a clash, and a rename call that refuses when the file changed on disk since the last read.
- Folder watch with `notify`, sending create, change, delete and rename events.
- Conflict copy: write the given text to `<name> (conflict YYYY-MM-DD HHMM).md`.
- Delete to the system Trash.
- Search: title and first line in memory, body scan from disk, results ranked pinned first, then by modified time.
- Fixture tests for every item above.

Done when: `cargo test -p notaloy-core` passes on devaloy, and the tests prove these cases: an unchanged note saves byte-identical with front matter, without it, with CRLF line ends and with Japanese text; a title change renames the file; a clash gets ` 2`; a file changed on disk blocks the rename; a conflict copy has the expected name.

### Phase 4: App shell

Attended: the owner runs the shell check list on the Mac.

Tasks:

- Accessory activation policy, menu bar icon with "New Note", "Open Notes Folder" and "Quit".
- Global hotkey from the config (default ⌥N) toggles the panel. Esc hides it. Focus loss hides it.
- One `PopUp` panel that keeps its position between summons. Hide uses `orderOut` and never closes the window.
- The editor adapter loads the last open note on summon, autosaves on edit and on hide, and calls the rename on hide.
- Write the Mac check list to `docs/qa/`.

Done when: the hotkey shows and hides the panel from any app, the note survives quit and relaunch, a title change renames the file after hide, and `docs/perf/footprint.csv` holds the first hidden and open numbers for the real app.

### Phase 5: Markdown editing and keyboard model

Attended: the owner runs the editing check list on the Mac.

Tasks:

- MVP block set: H1 to H3, bullet, ordered and task lists, quote, fenced code, horizontal rule.
- MVP inline set: bold, italic, strikethrough, inline code, links that open with ⌘-click.
- Markdown shortcuts while typing (`# `, `- `, `[ ] `, three backticks).
- Raycast key map for blocks and inline styles: ⌥⌘1 to ⌥⌘3, ⇧⌘7, ⇧⌘8, ⇧⌘9, ⌘Enter, ⌥⌘C, ⇧⌘B, ⌘B, ⌘I, ⇧⌘S, ⌘E, ⌘L.
- Syntax display as Phase 1 decided.

Done when: every key in the list above does its action on the Mac, and a note written only with keys saves as plain Markdown that matches a checked-in expected file byte for byte.

### Phase 6: Notes navigation

Attended: the owner runs the navigation check list on the Mac.

Tasks:

- ⌘N new note, ⌘P search list inside the panel, Enter opens, Esc returns to the note.
- ⇧⌘P pin and unpin, ⌘0 to ⌘9 open a pinned note, ⌘[ and ⌘] back and forward.
- ⌘K action panel that lists every action with its shortcut, including Delete.
- An external edit to the open note reloads it when the note is not dirty. On a dirty note, the conflict copy rule applies.

Done when: the owner can create, find, pin, open and delete notes with the keyboard only, an edit in another editor shows in the panel within 1 second, and an edit in another editor on a dirty note leaves a conflict copy and loses no text.

### Phase 7: Footprint tuning

Attended: the owner runs the footprint protocol on the Mac.

Tasks:

- Measure with the protocol in `docs/perf/README.md`. Find the largest regions with `vmmap --summary`.
- After 10 minutes hidden, drop the editor entity and the note text, keep the window, and measure again.
- If hidden is still above the target, find the next largest region and reduce it. Closing the window is not an option.
- Check that the 4-hour soak does not grow more than 5 MB.

Done when: `docs/perf/footprint.csv` shows open at 80 MB or less and hidden at the Phase 1 hidden value plus 10 MB or less on the release build, and the 4-hour soak grows 5 MB or less.

## Open questions

None. The grill on 2026-10-29 settled every question. No decision is deferred.

## Non-goals

- Windows and Linux builds, and the Wayland work. The Wayland direction is recorded above for the later plan.
- Mobile apps.
- The GitHub repo and CI. The owner creates them after the first test on the Mac.
- Cloud storage and sync. A user can point the folder at iCloud Drive, but the MVP does nothing special for files that are not yet downloaded.
- Signing, notarization, installer, auto-update.
- Spell check, VoiceOver and screen reader support, Services and Writing Tools.
- Blur and a panel height that grows with the content.
- Images, tables, wiki links, tags, folders inside the notes folder, footnotes, math.
- A settings window, themes beyond the system light and dark, export.
- SQLite search index.
- An in-app "Recently Deleted" list.
