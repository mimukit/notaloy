# Plan: Notaloy web app and sync on one Durable Object

Grilled: 2026-12-30

This plan adds to [0002](0002-plan-notaloy-blood-v1-2026-12-29.md). It does not replace it.

## Context

Notes exist only on one Mac today. The owner wants to read and edit them from any device with a browser. The project is open source, so other people should later be able to deploy their own copy.

The work succeeds when the owner writes a note on the Mac, opens it in a phone browser, changes it there, and sees the change on the Mac, with no text lost when both devices change the same note.

The owner also wants to learn Durable Objects with this project. That is one reason for the choice of storage below.

## Design decisions (settled)

### Chosen by the owner on 2026-12-30

| Decision | Resolution |
|---|---|
| Server | Cloudflare Workers, on the owner's paid plan |
| Storage | One Durable Object with SQLite holds all notes of a deployment. R2 is not used |
| Users | One person for each deployment |
| First version | Read and edit while online. Unsent text stays in the browser if the connection drops |
| Conflicts | Each note has a version number. A save names the version it started from. The object refuses to overwrite a newer version and keeps the text as a conflict copy |
| History | Each note has its own history in a table. A restore changes only that note. Keep the last 50 versions |
| When a version is kept | Before a save overwrites the text, if the newest kept version is more than 10 minutes old. Also before each restore, delete or conflict |
| Login now | Cloudflare Access |
| Login later, for other people | A built-in login that uses a secret entered during deployment. The app refuses every request until the secret exists |
| Address | A subdomain of the owner's own domain. This public plan does not name it. The domain is already active on Cloudflare |
| Time signed in | One month on each device. `web/README.md` explains how to end a session, for example for a lost phone |
| Conflict on the web page | The user's text stays open as the conflict copy, with a message that links to the other version. The Mac keeps the rule of plan 0002 |
| Order of work | The web app first, Phases 1 to 7. Then multiple notes on the Mac (plan 0002, step 2). Then Mac sync |
| Notes before Mac sync exists | The web app can upload `.md` files |
| Sign-in through Access | GitHub, with a passkey on that account |
| Deleted notes | Restorable for 30 days, then removed with their history |
| Delete on one device and edit on another | The edit wins, so no text is lost |
| Privacy towards Cloudflare | Accepted for now: Cloudflare can technically read the notes. The guide for other people says so clearly. End-to-end encryption can be added later if needed |
| Mockup approved | 2026-12-30, round 1, option B "One page", file `round-1/option-b.png`. The owner keeps it outside this repository |
| Design read of the mockup | Only the note is on the page, as in the Mac app. On a desktop, a panel with search and the list opens over the note. On a phone, the list is its own screen. History is a row of versions below the header, with the old text below it and "Restore this version" at the right. A conflict message is plain text above the note |
| Corrections to the mockup | The panel is centred in the window. "Saved" does not move the text of the note. An old version has no text cursor, because it is read only. The history row scrolls sideways when the versions do not fit. "Recently deleted" is also at the end of the desktop panel |
| Screens without a mockup | History on a phone uses the same scrolling row, with "Restore this version" on its own line. The missing light or dark version of a screen uses the colours in `native/theme.m` |

### Structure that follows from them

| Decision | Resolution |
|---|---|
| Place in the repository | `web/`, with its own `package.json` and lockfile. The deploy button needs a subdirectory that uses nothing outside itself |
| Server language | TypeScript. Blood's HTTP and TLS packages are early pre-alpha |
| Tooling | Wrangler. Its deploy button asks for secrets on the setup page, and the button does not do this for projects that use the newer `cf` tool |
| Web page | Plain HTML, CSS and TypeScript, served as static assets of the same Worker. No Blood `ui.web`, because its multi-line editor cannot be edited yet |
| Markdown rules | `src/markdown.blood` compiled to WebAssembly, decided in Phase 2 on 2026-12-30. For `tests/sample.md` and more samples with Bangla, emoji, nested lists and CRLF, its results equal those of the native build. The compiled file is committed in `web/markdown/`, because Cloudflare's build has no Blood compiler. `scripts/wasm.sh` makes it |
| Editor | CodeMirror 6, decided in Phase 2 on 2026-12-30. Simulated composition of জ্ঞ, ক্ষ and স্ত্র in Chromium keeps every letter, also next to hidden marks and in lists. **Still open: the owner types these letters on a real Android phone and on the Mac.** If letters are lost there, a plain text area without hidden marks replaces it. The rule against third-party packages stays in force for the Mac app only |
| Identity of a note | A random ID from the server. The ID never changes when the title or the file name changes |
| Text of a note | The exact content of the `.md` file, with front matter. The server never rewrites it |
| Repeated saves | Each save has its own ID. When a device repeats a save after a lost answer, the server returns the first answer and makes no conflict copy |
| Who makes the conflict copy | The Durable Object, in the same step as the refused save, so a closed browser cannot lose it |
| Save rate from a device | 2 seconds after the last key, and at least every 10 seconds during steady typing. The Mac still saves to disk after 0.5 seconds |
| Live updates | WebSockets with the Hibernation API, for the web page only. The Mac app uses plain HTTPS requests |
| Mac sync | Fetch changes when the window opens. Send after a save and when the window hides. Nothing runs while hidden, and nothing polls |
| Mac code split | Blood decides what to send and what to do with the answer. Objective-C calls `NSURLSession` and the Keychain behind the `Desktop` service |
| Access rule | Set on the hostname, not on the whole Worker, because a rule on the Worker blocks WebSockets with a 403 error. The `workers.dev` address and preview addresses are off, because people could go around the rule there |
| Login check in the Worker | The Worker checks the signature, audience and expiry of the `Cf-Access-Jwt-Assertion` token on each request. Cloudflare's ready-made `ctx.access` does not reach a Worker that also serves static files |
| Requests from other sites | Writes and WebSocket connections are refused when the `Origin` header is not the app's own address |
| Expired login | The page keeps the unsent text and asks the user to sign in. It never drops a save silently |
| Domain name in the configuration | Set in the Cloudflare dashboard, not in committed files |
| Search | SQLite FTS5 with `unicode61` and the categories `L* N* Co Mn Mc`, which keep Bangla vowel signs inside words. Text and search words are normalised to NFC first. The default rules split the words: a search for `কা` also found `কিতাব` in a local test on 2026-12-30 |
| Saves in flight | One at a time for each note on each device, so that a device cannot conflict with itself |
| Largest synced note | 1 MB. A larger note stays on the Mac, with a message. One database row can hold 8 MB |
| File names | The Mac names the files, also for notes from the web, with the rule of plan 0002. The zip download uses the same rule. The name is not part of the identity |
| Files that are not UTF-8 | Stay on the Mac and are never sent |
| Mac setup | A small window for the server address and token, made only when the user opens it. The token goes in the Keychain, never on the command line |
| Privacy | No note text, title or search word in a URL or a log. Search uses POST. The page never inserts note text as HTML, and a content security policy blocks outside scripts |
| Public repository | No account ID, hostname, email address or token in committed files |
| Server tests | Vitest with `@cloudflare/vitest-plugin`, which runs a real Durable Object locally. Files are in `web/test/` |
| Browser tests | Playwright against the local Worker. Files are in `web/e2e/` |
| House rules for the screens | Colours, sizes and spacing from `native/theme.m`. Light and dark follow the system. Solid background without blur. Marks show only on the cursor's line. Reduced motion is respected. New: the page works from 360 px wide |

## Approach

One Worker serves the page and a small API. It checks the login and passes each request to one Durable Object. The object has four parts: `notes`, `note_versions`, a log of changes with an increasing number, and a search index. A device sends the last change number it knows and receives everything after it.

Reused from this repository:

- `src/markdown.blood`: the pure rules for paragraphs, links, titles and word counts. Its UTF-16 offsets match JavaScript strings.
- `native/theme.m` and `docs/images/`: the approved look.
- `tests/sample.md` and the tests of `markdown.blood`: shared samples for the web editor.
- `src/store.blood` and the `Desktop` service in `src/bridge.blood`: the places where the Mac sync connects.

Rejected:

- **R2 with `.md` files:** simple conflict checks, but no search, no list of changes and no history. The Mac keeps `.md` files anyway.
- **One Durable Object for each note:** Cloudflare's own restore would work for each note, but the list and search would need a second object with a copy of the data.
- **`rclone bisync` with an own server:** its manual warns about data loss, and it still needs a web server and a login.

### Phase 1: Look of the web app (built 2026-12-30)

- Make mockup images of the note list, the editor, the history panel and a conflict copy, for a phone and for a desktop browser. Keep them outside the repository.
- Record the approval in the decisions table with its date.

Done when: the decisions table names the approved mockups and the approval date.

### Phase 2: Trial of the editor and the WebAssembly file (#2) (built 2026-12-31)

Attended: the owner types Bangla on a real Android phone and on the Mac.

- Compile `markdown.blood` to WebAssembly and call the four exported functions from a page. The code compiles for `wasm32-unknown-unknown`, but linking needs `wasm-ld`, which `brew install lld` provides.
- Build a throwaway page with CodeMirror 6 that hides marks outside the cursor's line.
- Compare the WebAssembly results with the native results for `tests/sample.md`.
- If the WebAssembly file fails, use a TypeScript version of the same rules, tested against the same samples.
- If CodeMirror fails with Bangla, use a plain text area without hidden marks.

Done when: the decisions table records the editor and the Markdown method, the owner has typed জ্ঞ, ক্ষ and স্ত্র on both devices with no lost letter, and the throwaway page is deleted.

### Phase 3: Empty Worker behind the login (#2) (built 2026-12-31)

Attended: the owner signs in to Cloudflare, sets the Access rule and approves the deployment.

- Create `web/` with the Worker, one empty Durable Object, a page that says who is signed in, and the test setup.
- Add the web checks to `scripts/test.sh`, so that one command still runs everything. Update `AGENTS.md` with the `web/` folder, its commands and its package rule.
- Check the signed Access token inside the Worker. Without a valid one, the Worker refuses the request, including the page itself.
- Connect the subdomain, set the Access rule on it with GitHub sign-in, and turn off `workers.dev`.
- Write the setup steps in `web/README.md`, without personal values.

Done when: the owner signs in from a phone and sees the page, a request without a login gets no page and no API answer, the `workers.dev` address does not answer, a WebSocket connects through Access, and the repo's done-gate passes.

### Phase 4: Notes in the Durable Object (#2) (built 2026-12-31)

- Create the tables, with numbered schema changes that run when the object starts.
- Build the API: list, read, create, save, delete, and changes since a number.
- Add the version check, the conflict copy and the repeated-save check in one transaction.
- Add the history: keep versions, list them, read one and restore one.
- Add the download of all notes as a zip of `.md` files.

Done when: the repo's done-gate passes with tests that show these results: two saves from the same version keep both texts, a repeated save makes no conflict copy, a restore changes one note and no other, version 51 removes the oldest version, and the zip holds the same bytes that were saved.

### Phase 5: Web app (#2) (built 2026-12-31)

- Build the list and the editor from the approved mockups, for phone and desktop.
- Add create, edit, delete, history, restore, upload of `.md` files and download.
- List deleted notes for 30 days, with a restore action.
- Show the state of the save: saved, sending or not sent.
- Keep unsent text in the browser, and send it when the connection returns, also after the page was closed.
- Show a conflict copy as its own note, with a message.

Done when: the repo's done-gate passes with browser tests that show these results: a note created on a phone-size page opens on a desktop-size page, text typed without a connection arrives after it returns, and each screen matches the approved mockup with the corrections in the decisions table.

### Phase 6: Search and live updates (#2) (built 2026-12-31)

- Add search with the word rules from the decisions table.
- Add WebSockets with the Hibernation API. A change on one page appears on another open page, but never replaces text that is not sent yet.
- Count the database rows for each save. Update the search index less often if heavy use would pass the free plan's limit of 100,000 written rows a day.

Done when: the repo's done-gate passes, a test finds a Bangla word and an English word and shows that `কা` does not find `কিতাব`, two open pages show the same change without a reload, and `web/README.md` records the measured rows for each save.

### Phase 7: First real use (#2)

Attended: the owner approves the deployment and uses the web app with real notes.

- Deploy, then check login, save, history, restore and download on the deployed copy.
- Test Cloudflare's full restore on the deployed copy with test notes only. It does not work in local development.
- Write the steps for a backup and for an emergency restore in `web/README.md`.

Done when: the owner has created and edited a note from a phone and a desktop browser on the deployed copy, and the emergency restore has worked once with test notes.

### Phase 8: Mac sync

Attended: the owner enters the token and approves the first sync of `~/Notes`.

This phase starts only after step 2 of plan 0002 is built: multiple notes, folder watch, Trash and conflict copies.

- Keep a small sync file outside the notes folder, with the ID, file name, version and content hash of each note. A note is unsent when its hash differs, so a restart loses nothing.
- Fetch changes when the window opens, and send after a save and on hide. An unsent note waits for the next time the window opens.
- Move a file to the Trash when its note was deleted on another device.
- Create the Access service token. Show a message when it expires.
- Build the setup window and store the token in the Keychain. Sync is off until a server address and a token exist.
- Test with a local Worker and a folder below `.build/`, never `~/Notes`.

Done when: the repo's done-gate passes, a note goes from the Mac to the browser and back unchanged byte for byte, a change on both sides keeps both texts, the app still works without a connection, and the median after 5 minutes hidden is at or below 15 MB with sync on.

### Phase 9: Deployment by other people (#2) (built 2026-12-31)

Attended: the owner tests the deploy button with a separate Cloudflare account on the free plan.

- Add the built-in login: one password from a deployment secret, a limit on wrong attempts, a secure session cookie, and separate tokens for the Mac app that the user can revoke.
- Keep Cloudflare Access as the other choice. With neither one set up, the app refuses every request.
- Add the deploy button and a setup guide.
- Run a security review of the login before the button is published.

Done when: a new free account deploys the app from the button and signs in by following only the guide, a copy without a secret refuses every request, and the security review has no open serious finding.

## Migration and rollback

- **Server tables (Phase 4):** they are new, so no old data moves. Later schema changes only add, and each has a test that starts from the version before it.
- **First sync of the Mac folder (Phase 8):** copy `~/Notes` to a dated folder first. The first sync only adds on both sides and never deletes. When the same file name exists on both sides with different text, keep both.
- **Undo on the Mac:** turn sync off. The `.md` files stay complete and the app works as before. The dated copy restores the state before the first sync.
- **Undo on the server:** use the history for one note. Use Cloudflare's restore, up to 30 days back, for damage to the whole database. That restore also takes back every other note.
- **Leaving:** the zip download gives all notes as `.md` files.

## Open questions

- (agent) Does the Keychain ask again after each unsigned rebuild of the Mac app?
- (agent) Do network calls raise the hidden memory before the restart gives it back, and does an unfinished request at the 60-second restart need extra care?
- (agent) How does the Mac recognise a file that was renamed while the app was closed? The content hash is the first candidate.

## Non-goals

- An Android or iOS app. The web app covers phones for now.
- Opening the web app without a connection.
- Several people in one deployment, sharing, or two people typing in one note at the same time.
- End-to-end encryption in this plan. It can come later, and server search would then need a new design.
- Images and other attachments.
- A server outside Cloudflare.
- An automatic backup to R2 or to an own server. It can follow later.
- Changes to the look or the shortcuts of the Mac app.
