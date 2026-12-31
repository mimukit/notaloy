# Notaloy web app

A Cloudflare Worker with one Durable Object. It serves a page to one person, who signs in through Cloudflare Access.

You can write, search, delete, restore, upload and download notes, and read their history. An open page shows a change from another device at once. The [plan](../docs/plans/0003-plan-web-app-durable-object-2026-12-30.md) lists what comes next.

> [!NOTE]
> Cloudflare can technically read what is stored in this app. There is no end-to-end encryption.

## Development

You need Node.js 24 or later and [pnpm](https://pnpm.io).

```sh
pnpm install
pnpm exec playwright install chromium
```

| Command | What it does |
|---|---|
| `pnpm run dev` | Runs the app at <http://localhost:8787>, signed in as a test person |
| `pnpm run check` | Runs all checks below at the same time, in some seconds |
| `pnpm run typecheck`, `pnpm run lint` | Check the types and the style |
| `pnpm run test` | Runs the tests of `test/` in the Workers runtime |
| `pnpm run e2e` | Runs the tests of `e2e/` in Chromium, for a desktop and for a phone |
| `pnpm run build` | Builds the page into `dist/` |
| `pnpm run deploy` | Builds the page and deploys to your Cloudflare account |

The Worker has no development mode without a login. `pnpm run dev` starts a small local server in front of it. That server signs a test token for each request, as Cloudflare Access does. The Worker itself is on port 8788 and refuses a request without a token. **Sign out** works there too, and a login page on port 8789 takes the place of Access.

`markdown/` holds the Markdown rules of the Mac app as WebAssembly. `scripts/wasm.sh` in the root of the repository makes it.

## API

`src/shared/api.ts` has the types of all answers. Every address needs the login, and a write also needs the `Origin` rule below. All values are JSON.

| Request | Body | What it does |
|---|---|---|
| `GET /api/notes` | | Lists the notes, the newest text first, without their texts |
| `POST /api/notes` | `save`, `text` | Creates a note |
| `GET /api/notes/ID` | | Reads a note, also a deleted one |
| `PUT /api/notes/ID` | `save`, `base`, `text` | Saves a note |
| `POST /api/notes/ID/delete` | `save`, `base` | Deletes a note for 30 days, and then for good |
| `POST /api/notes/ID/restore` | `save` | Brings a deleted note back |
| `GET /api/notes/ID/versions` | | Lists the older texts with their times. The present text is not in the list |
| `GET /api/notes/ID/versions/VERSION` | | Reads an older text |
| `POST /api/notes/ID/versions/VERSION/restore` | `save`, `base` | Makes an older text the present one |
| `GET /api/deleted` | | Lists the deleted notes |
| `POST /api/search` | `words` | Finds notes, see [Search](#search) |
| `GET /api/changes/NUMBER` | | Lists what changed after this number. 0 gives everything |
| `GET /api/download` | | Gives all notes as a zip of `.md` files |
| `GET /api/live` | | Opens a WebSocket for a page, see [Live updates](#live-updates) |

### Write

- **`save`** is a new ID for each write: 16 to 64 letters, digits, `-` or `_`, such as a random UUID. When no answer arrives, send exactly the same request again. The server returns the first answer and does nothing. When the text changed since then, repeat the old request first, and then send the new text with a new ID.
- **`base`** is the `version` of the note that the user saw.
- **The answer** has `outcome`, `id` and `version`. Go on with this `id` and this `version`.
- **A conflict** has the outcome `conflict` and status 200. The note had a newer text and keeps it. The sent text is now a note of its own: `id` names this copy, and `conflictOf` names the first note.
- **A save to a deleted note** always brings the note back with the sent text, also from an old `base`. The deleted text stays in the history. This works after the 30 days too, but then the history is gone.
- **A delete or a restore of an old text** from an old `base` is refused with `changed`, because the note has a text that the user did not see.
- **The same text again** changes nothing.

The server remembers a `save` ID for 30 days. After that, a repeated save cannot lose text, but it can make a conflict copy, and a repeated create makes a second note.

### Changes

A version is the number of the last change of a note. Numbers grow over all notes and follow the clock, so they have gaps. Keep the `number` of an answer and ask with it the next time. The answer has each changed note once, with `deletedAt` for a deleted one, and in `removed` the IDs of notes that are gone for good. When `full` is true, forget every note that is not in the answer. This happens for 0, and for a number that is higher than the last one.

Always compare `check` after you applied an answer. It is the SHA-256, in hexadecimal, over one line `ID VERSION` for each note of the server, also for deleted ones, sorted and each with a line feed. `checkOf` in `src/shared/api.ts` calculates it. When your own notes give another value, ask again with 0.

The reason is Cloudflare's emergency restore. It takes back the whole database with everything that the object could remember, so the server does not know that there was one. After the next write, an old number looks valid again. Only the device still has the lost notes, and `check` shows it the difference. The restore needs no extra step for this.

### Refusals

A refusal is `{ "error": CODE, "message": TEXT }`. It never holds a part of a note.

| Status | Codes |
|---|---|
| 400 | `bad-request`, or `not-unicode` for a text with half of a surrogate pair |
| 404 | `not-found` |
| 410 | `gone`: the note was deleted more than 30 days ago |
| 405 | `wrong-method` |
| 409 | `changed`, or `save-id-used` when the ID belongs to another write |
| 413 | `too-large`: a note has at most 1,000,000 bytes of UTF-8 |
| 500 | `failed`: nothing was done, or the answer was lost. Send the same request again |

The Worker answers 403 and 503 in plain text when the login is missing.

### Search

The words are in the body and not in the address, because an address can reach a log. They have at most 200 UTF-16 units. The answer has at most 50 `notes` with all of the words, the newest text first, and `more` is true when there are others. `preview` is the first line with a found word, without its Markdown marks and cut to about 160 units. When only the title has a word, `preview` is the start of the note. Deleted notes are not found.

- **A word finds every word that begins with it.** This is so for each word and not only for the last one, because Bangla puts its endings at the word: `বাজার` finds `বাজারের`. The middle of a word is not found.
- **Vowel signs belong to their word.** So `কা` finds `কাজ` and not `কিতাব`.
- **Forms that look the same are the same.** Both sides are in NFC and without joiners, so both ways to write `ড়`, `ঢ়` and `য়` find each other. Capitals and the accents of Latin letters make no difference. The signs of Bangla do: `চাদ` does not find `চাঁদ`. The stored note does not change.
- **Nothing that the user types is a command.** `src/worker/search.ts` puts each word in quotes for SQLite.

The page asks 200 milliseconds after the last key and drops a late answer. Text that is not sent yet is searched in the page. Without a connection, the page searches the loaded titles and previews and says so.

### File names in the zip

A name is the title in small letters, with `-` between the words, such as `বাজারের-তালিকা.md`. A note without a title is `untitled.md`. A second note with the same name gets ` 2`. A conflict copy is `NAME (conflict YYYY-MM-DD HHMM).md`, with the time in UTC. The files are not compressed.

## Unsent text

`src/page/outbox.ts` holds these rules, and `src/page/store.ts` the parts of the browser that it needs.

- **When a text goes out:** 2 seconds after the last key, at least every 10 seconds during steady typing, and at once when the page is hidden or the user leaves the note. Each note has one request at a time, over all tabs of the browser. A Web Lock for each note does this. A page that is hidden sends at once, because it may never run again. When another tab sends the same note just then, it waits too, and its text stays in the browser. Nobody waits longer than 5 seconds for a tab that stopped.
- **When a text of the server takes the place of the text on the page:** only when its version is higher, when there is no unsent text and when no input method composes. This one rule holds for a read, for news from another tab and for a restore. A text that comes too early waits until the page may show it. A late answer with an older version is dropped. `Draft.follow` holds the rule, and `Outbox.follow(ID)` asks the server. It is safe to call at any time and many times.
- **What the browser keeps:** only text that the server may not have, in the IndexedDB database `notaloy`. It is written after each change, with the exact request that has no answer yet and with the `save` ID of the next request. A page that closes sends its text without waiting for the store, and the next page repeats the request with the same ID, so the server does it once. The entry goes away as soon as the server has the text. Lists, saved notes and old versions are never stored, and the title of a note is not in the title of the page, because the browser keeps that in its history.
- **After a lost answer:** the page sends the same request again, and then the newer text on top of the answer. The answer to a repeated request can be old, so the page then asks for a newer text. A delete or a restore without an answer goes out a second time with the same ID. When that gets no answer too, the page says that it does not know the result.
- **What counts as saved:** only an answer with the ID of the note, a version and an outcome. Every other answer counts as a failure.
- **When it tries again:** after 2 seconds, then after twice as long each time, up to 5 minutes. It also tries when the connection returns, when the user comes back to the page and when the page opens. Nothing runs when all text is sent.
- **Two tabs:** each tab has its own entry and holds a Web Lock for it. Another tab takes an entry over only when that lock is gone, because its tab closed or crashed. After each save, a tab gives the text to the other tabs through a `BroadcastChannel`, and a tab without unsent text goes on from it. One device makes a conflict copy only when two tabs had unsent text of the same note at the same time.
- **Ended login:** a redirect, 401, 403 or a page of HTML means that the login ended. The text stays, and the page shows a link that signs in again.
- **A note that the server lost**, for example in an emergency restore, becomes a new note, and the address of the page changes to the new ID. This also happens to a text that was saved before: when the server has no such note or only an older version, the page sends its text again. Beside an older text it becomes a conflict copy. All tabs and devices with the same text use the same `save` ID, so they make one note.
- **A note that is deleted** stays on the screen with a message. A change of its text brings it back.
- **A text that cannot be saved:** a text that the server can never take stays in the browser until the user changes it, and the page says why.
- **A browser that does not keep text:** the page says "kept in this browser" only after the browser confirmed it. A store that fails, or that does not answer in 1 second, counts as not kept. The page says so, also for a note that the user has left, and the browser warns before the page closes.
- **A new note** has an address that starts with `#new-` until the server gives it an ID. The tab remembers in `sessionStorage` which ID it got, so that Back finds it. This is only a pair of random IDs, and it ends with the tab.
- **Sign out** works only when no tab has unsent text. So it removes nothing, and no text or title of a note stays in the browser.

Two limits: Safari can delete the data of a site after 7 days of use without a visit to it, also unsent text. And when an answer to a new note is lost, the list can show the note twice until the page has sent its request again.

## Live updates

An open page has a WebSocket. After each write, the server sends the ID and the new version of the note over it, and never a part of the note. The page then reads the note and its list as usual, with the login and with the rules of the section above. So a live change never replaces unsent text, and it waits for the end of a composition. The history screen keeps the version that the user looks at, and a message says that the note changed.

- **Who may listen:** only a person with a login, from the page's own address. A service token is refused. A program asks for `changes` when it needs them.
- **How long:** a WebSocket ends when the login of its page ends, and after 15 minutes at the latest. The page then connects again and passes the login check again. The end is stored with the WebSocket, so it also holds when the server was not in memory.
- **After a break:** the page connects again after 1 second, then after twice as long each time, up to 5 minutes. A random part keeps many pages from coming at the same moment. It also connects when the connection returns and when the user comes back. Then it asks for `changes` and compares `check`, so it misses nothing.
- **A hidden page** closes its WebSocket after 1 minute.
- **No polling:** once a minute the page sends `ping` to see that the connection still works. Cloudflare's runtime answers it without waking the object. Every other message of a page is ignored, and one above 1000 units ends the WebSocket.
- **A page that cannot be told** makes no save fail.

**Cost:** open pages cost no running time while nothing happens, because the object [hibernates](https://developers.cloudflare.com/durable-objects/best-practices/websockets/). Cloudflare [counts](https://developers.cloudflare.com/durable-objects/platform/pricing/) one request for each new WebSocket and one for each 20 incoming messages, and nothing for outgoing ones (read on 2026-12-31).

## Storage

One Durable Object holds everything in SQLite. `src/worker/schema.ts` has the tables and explains their columns. To change the schema, add an entry to `CHANGES` that only adds, and never edit an old one. The object applies the missing entries when it starts.

A usual save writes 2 rows: the note and the answer to the save. The answer costs one more row when it is removed after 30 days. A save that keeps an old text writes 3 rows, and 4 when the history is full. `test/notes.test.ts` counts these rows with `rowsWritten`.

The search index holds words and no second copy of the texts. A save does not touch it. The next search first brings in the notes that changed since the last one, so its answer is always complete, and ten saves between two searches cost one update. After 30 days, the words of a deleted note go away with it.

| Size of the note | Rows of a save | Rows of the first search after it |
|---|---|---|
| 500 bytes | 2 | 2 and about 7 in the index |
| 100 KB | 2 | 2 and about 71 in the index |
| 1 MB | 2 | 2 and about 350 in the index |

A second search without a change in between writes nothing. The last test of `test/search.test.ts` measures these numbers, each as the mean of 16 saves beside 100 other notes. `rowsWritten` does not count the inner tables of the index, so the test compares their rows before and after. Nearly all words of its long notes differ, so real notes need fewer rows. Cloudflare does not say how it counts the inner rows, so the table counts all of them.

Heavy use is 5,000 to 10,000 saves on a day. 10,000 saves write about 20,000 rows, and removing their answers later costs 10,000 more. When a search follows every second save of a short note, this adds about 45,000 rows. Together this is 75,000, and the free plan allows 100,000 rows on a day. With a 100 KB note, about 900 searches on such a day, each after a new save, would reach the limit. A new WebSocket adds at most a few rows, because it sets an alarm for its end.

## Set up your own copy

You need a Cloudflare account with an active domain and Zero Trust, and a GitHub account. The steps use `notes.example.com` as the address and `your-team` as the Zero Trust team name. Do not commit your own values.

### 1. Deploy the Worker

```sh
pnpm exec wrangler login
pnpm run deploy
```

The Worker has no address yet. Until step 5 it refuses every request.

### 2. Let Access use GitHub

Protect the GitHub account with a passkey first, because it opens your notes.

1. In GitHub, open **Settings**, **Developer Settings**, **OAuth Apps**, and select **New OAuth app**.
2. Enter `https://your-team.cloudflareaccess.com` as the homepage URL.
3. Enter `https://your-team.cloudflareaccess.com/cdn-cgi/access/callback` as the redirect URI.
4. Register the app, and generate a client secret.
5. In the Cloudflare dashboard, open **Zero Trust**, **Integrations**, **Identity providers**.
6. Add **GitHub**, and enter the client ID and the client secret.

### 3. Create the Access application

Set the rule on the hostname. Do not turn on Access for the whole Worker, because that rule blocks WebSockets with a 403 error.

1. Open **Zero Trust**, **Access controls**, **Applications**, and select **Create new application**.
2. Select **Self-hosted and private**, then **Add public hostname**.
3. Enter `notes.example.com` without a path, so that the rule covers every address of the app.
4. Create a policy with the action **Allow**. Its only **Include** rule is **Emails** with the address of your own GitHub account, such as `you@example.com`.
5. Select only GitHub as the identity provider.
6. Set **Session Duration** to one month.
7. Create the application.
8. Copy the **Application Audience (AUD) Tag** from **Additional settings**.

A rule such as **Everyone**, or **Login Methods** with GitHub, lets every GitHub user in. Use neither.

The global session decides how often GitHub asks you again. Open **Access controls**, **Access settings**, and set **Set your global session duration** to one month too.

### 4. Connect the domain

1. Open **Workers & Pages**, and select the Worker `notaloy`.
2. Open **Settings**, **Domains & Routes**, and select **Add**, then **Custom Domain**.
3. Enter `notes.example.com`.
4. Check in the same place that `workers.dev` and **Preview URLs** are off. `wrangler.jsonc` turns both off on each deployment. The Access rule does not cover them.
5. Turn on **Always Use HTTPS** in the SSL/TLS settings of the domain.

The hostname becomes public in the certificate logs. This does not open the app.

### 5. Tell the Worker about the login

In the **Settings** of the Worker, add two variables of the type text:

| Name | Value |
|---|---|
| `TEAM_DOMAIN` | `https://your-team.cloudflareaccess.com` |
| `POLICY_AUD` | The AUD tag from step 3 |

The Worker checks the signed token of Access on each request. It refuses every request while one of these values is missing or wrong.

### 6. Check it

1. Open `https://notes.example.com` on a phone. After the login with GitHub, you see your notes. The menu behind the three dots says who is signed in.
2. Open the address in a private window without a login. You see the login page and nothing of the app.
3. Open the old `workers.dev` address of the Worker. It does not answer.

## Later deployments

`pnpm run deploy` keeps the domain and the variables that you set in the dashboard:

- **Domain:** `wrangler.jsonc` has no `routes`. Cloudflare's [documentation](https://developers.cloudflare.com/workers/wrangler/configuration/#source-of-truth) tells you to leave out `route` and `routes` and to set `workers_dev` to `false` when you manage routes only in the dashboard. Wrangler 4.177 changes custom domains only when the file lists some.
- **Variables:** `keep_vars` is on. Without it, Wrangler overrides the variables of the dashboard.
- **Secrets:** Wrangler never deletes a secret during a deployment.

Look at the domain after your first two deployments, because this was read in the documentation and not tested on a real account.

## End a session, for example of a lost phone

1. Open **Zero Trust**, **Access controls**, **Applications**, and edit the application.
2. Select **Revoke existing tokens**. This signs out every device from this app.
3. Open **Team & Resources**, **Users**, select your user, and then **Action**, **Revoke**. This ends the global session. Otherwise the phone gets a new token without a login.
4. In GitHub, open **Settings**, **Sessions**, and end the session of the phone. Otherwise the phone can sign in again through GitHub.
5. Sign in again on your other devices. Access can refuse this for up to one minute.

A page that is open on the phone can keep its live connection for at most 15 minutes. Over it the page hears only the IDs and versions of changed notes, and no text. It cannot load, search or save anything after its tokens end. The note that is on its screen stays there until the page is closed.

To sign out on the device itself, select **Sign out** in the menu. It opens `https://notes.example.com/cdn-cgi/access/logout`.

## Programs without a browser

A program, such as the Mac app later, uses a service token of Access. Create it in **Access controls**, **Service credentials**, **Service Tokens**. Then add a second policy to the application, with the action **Service Auth** and only this token.

The Worker refuses a write or a WebSocket from another site. It compares the `Origin` header with its own address. A browser always sends this header with such requests. A service token without the header is accepted, because a program does not send it and no browser holds the token. A person without the header is refused. A service token cannot open a WebSocket at all.
