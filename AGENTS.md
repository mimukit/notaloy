# Notes for agents

Notaloy is a macOS quick-note app. Blood 0.0.25 holds the logic, and a thin Objective-C layer holds AppKit. The plan is `docs/plans/0002-plan-notaloy-blood-v1-2026-12-29.md`.

`web/` is the web app: one Cloudflare Worker with one Durable Object, in TypeScript. Its plan is `docs/plans/0003-plan-web-app-durable-object-2026-12-30.md`.

## Commands

| Task | Command |
|---|---|
| Build the app | `scripts/build.sh` writes `build/Notaloy.app` |
| Unit tests, linter and all checks of `web/`, some seconds, no windows | `scripts/test.sh --unit` |
| All tests and checks, about 3 minutes, opens windows | `scripts/test.sh` |
| Measure, about 20 minutes, opens windows | `scripts/measure.sh` |
| Build the Markdown rules for `web/`, needs `brew install lld` | `scripts/wasm.sh` |
| Install the packages of `web/` | `cd web && pnpm install && pnpm exec playwright install chromium` |
| Only the checks of `web/` | `cd web && pnpm run check` |
| Run the web app on this Mac, signed in, on port 8787 | `cd web && pnpm run dev`. With `--login password` it has the built-in login |

Run `scripts/wasm.sh` after each change to `src/markdown.blood`, and commit `web/markdown/`. Cloudflare's build has no Blood compiler, so the compiled file is in the repository. `scripts/test.sh` fails when it is old.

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
| `tests/markdown_fixture.py` | Writes what the native Markdown rules say, for the tests of `web/` |

- Decisions go into Blood. Objective-C calls AppKit and draws.
- The app logic uses the `Desktop` service and never `Native`, so that tests can replace AppKit.
- The app blocks on the event loop. It never polls.
- The text view never changes the note by itself. Hiding a mark is only visual.
- Do not add Blood's `ui` package, a web view, SwiftUI or a third-party package to the Mac app. Only `web/` may have third-party packages, with exact versions and a committed lockfile.
- Set text attributes only where they change. Setting the same ones again makes TextKit lay out the text many times over.
- Do not change attributes while an input method composes.
- The approved look is in `docs/images/`. `tests/check_look.py` fails on any changed pixel. Replace the images only when the owner approves a new look.

### Web app

| File in `web/` | Job |
|---|---|
| `src/worker/index.ts` | Checks every request, then answers it or passes it on |
| `src/worker/login.ts`, `access.ts` | Who sent a request, and which login counts. `access.ts` is the only place that knows about Cloudflare Access |
| `src/worker/password.ts`, `logins.ts` | The built-in login: the sign-in page, cookies and tokens. Its rows, and the limit on wrong passwords |
| `src/worker/responses.ts` | Security headers, and the files of the page |
| `src/worker/api.ts` | The addresses of the API, and the check of every value in a request |
| `src/worker/notebook.ts`, `schema.ts` | The Durable Object: the only code that reads and writes notes, and its tables |
| `src/worker/search.ts` | The search index, the search query and the found line |
| `src/worker/names.ts`, `zip.ts` | The file names of notes, and the download |
| `src/shared/api.ts` | The types that the page and the Worker share |
| `src/shared/markdown.ts` | Calls the compiled Markdown rules. Works in the page and in the Worker |
| `src/page/main.ts` | What each address shows, and what each button does |
| `src/page/outbox.ts` | Brings typed text to the server and loses none. Knows neither the page nor the browser |
| `src/page/store.ts`, `server.ts` | IndexedDB and Web Locks, and the requests with the meaning of each answer |
| `src/page/live.ts` | The WebSocket of the page: when it connects, and what it missed. Knows only IDs and versions |
| `src/page/note.ts`, `list.ts`, `history.ts`, `logins.ts` | The three screens, and the list of sessions and tokens |
| `src/page/editor.ts`, `marks.ts`, `line-endings.ts` | The editor, its hidden marks, and the line breaks of the note |
| `src/page/style.css`, `screens.css`, `editor.css` | The look, from `native/theme.m` |
| `markdown/` | Made by `scripts/wasm.sh`. Do not edit it |
| `test/`, `e2e/` | Vitest in the Workers runtime, and Playwright. `test/browser.ts` has false tabs, a false server and crashes for the outbox |
| `e2e/local.ts` | Runs the Worker locally behind a test login |

- `web/` uses nothing outside `web/` when it is built or runs.
- The Worker sees every request before a file is served, and refuses it without a valid login. Never add a way around the login, also not for development.
- One value of Access chooses Access, and then the password opens nothing. Half of the settings refuses every request. Keep it so in `loginFor`.
- The body of a request can arrive after its login has ended. Each method of `Notebook` that writes, or that belongs to a request with a body, takes the visitor and calls `#mayGoOn` right before the action, with no `await` in between.
- Store only hashes of cookies and tokens, made with `hashOf`. The password is their key, so a new password ends them all.
- `Logins.check` looks at the limit and counts a wrong password without waiting in between. Keep it synchronous, or many passwords at the same time pass the limit.
- A new API address that only a person may use needs `"person"` or `"session"` in its `route()`.
- `workers_dev` and `preview_urls` stay `false` in `wrangler.jsonc`, because the rule of Access does not cover those addresses.
- `web/README.md` is the guide for people who set up their own copy, with the development part at its end. It describes the API and how the server treats conflicts, repeated saves and deleted notes. Update it with the code.
- Every write goes through `#once` in `notebook.ts`, which makes it safe to repeat. A refusal is a returned value and not an error, because the text of an error can reach a log.
- Typed text goes only through a `Draft` of `outbox.ts`, also the text of an uploaded file. The browser keeps note text only while the server may not have it.
- A text of the server reaches the editor only through `Draft.follow`: it must be newer, without unsent text and without a composition. Report every text that the server has with `Outbox.heard` or `Outbox.wrote`, and ask for a newer one with `Outbox.follow`.
- The WebSocket carries IDs and versions, and never text. The page reads the note as usual. A socket ends with its login, at once when its session is ended, and after 15 minutes at the latest.
- A save does not touch the search index. `SearchIndex.update()` compares `text_version` before each search, so a new way to change a text needs a new `text_version` and nothing else. Whatever removes a note for good must call `forget()`.
- Never build a search query from raw text. Use `queryFor()`.
- Change the text of an open editor only with `load()`. `setState` of CodeMirror loses keys in Chrome on Android.
- Say "kept in this browser" only when `Draft.kept` is true.
- A test in `e2e/` makes its own notes with `newTitle()`, because all tests share one server. It moves the clock of the page and does not wait. A test about a change that the page must not hear at once calls `deafen()` first.
- Note text never becomes HTML. The content security policy blocks it too.
- Do not change the decorations of the editor while an input method composes.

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
