# Notaloy web app

Your notes in a browser, on your own Cloudflare account. One Cloudflare Worker with one Durable Object serves one person. You can write, search, delete, restore, upload and download notes, and read their history. An open page shows a change from another device at once.

> [!NOTE]
> Cloudflare can technically read what is stored in this app. There is no end-to-end encryption.

- [Set up your own copy](#set-up-your-own-copy)
- [Check the first deployment](#check-the-first-deployment)
- [Update to a new version](#update-to-a-new-version)
- [Limits of the free plan](#limits-of-the-free-plan)
- [Lost phone](#lost-phone)
- [Programs without a browser](#programs-without-a-browser)
- [Backup](#backup)
- [Emergency restore](#emergency-restore)
- [Development](#development)

## Set up your own copy

The free plan of Cloudflare is enough. First choose a login. The app refuses every request until one is set up.

| | Password | Cloudflare Access |
|---|---|---|
| You need | Only a Cloudflare account | Also a domain on Cloudflare, Zero Trust and a GitHub account |
| You sign in with | One password | GitHub, with its passkey |
| Good for | A quick start | The strongest login |

A good password is a long phrase of several random words, at least four, picked by a password manager and not by you. Do not use a sentence from a book or a song. The app refuses fewer than 15 characters, but it cannot see whether a password is easy to guess.

When a setting of Access exists, only Access decides, and the password opens nothing. This is so even when the settings of Access are not complete: then the app refuses every request.

### With the deploy button and a password

You need a GitHub or GitLab account too, because Cloudflare puts a copy of the code there.

> [!WARNING]
> The owner has not yet tested this button with a fresh account. The steps come from Cloudflare's documentation, read on 2026-12-31. The second way below does not need the button.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/mimukit/notaloy/tree/main/web)

1. Make a password with at least 15 characters, best in a password manager. A long phrase of random words is good.
2. Select the button, and sign in to Cloudflare.
3. Enter the password as `APP_PASSWORD`. Keep the other values, and make the new repository private if you like.
4. Start the deployment, and wait until it is done. The app has no address yet.
5. Give it one. Use [your own domain](#use-your-own-domain), or go on here for a free `workers.dev` address.
6. Open the file `wrangler.jsonc` in the new repository, and change `"workers_dev": false` to `"workers_dev": true`.
7. Commit the change. Cloudflare deploys again by itself.
8. Open **Workers & Pages** in the Cloudflare dashboard, select the Worker, and open the address that ends in `workers.dev`.
9. Sign in with your password.

Do step 6 in the file and not in the dashboard. The next deployment would turn the address off again. The file has `false` for everybody who uses Access, because the rule of Access does not cover this address. With the password it is safe, because the Worker checks the login itself.

If the page says that there is no login yet, the setup page did not store the password. Open the Worker, **Settings**, **Variables and Secrets**, and add a **Secret** with the name `APP_PASSWORD`.

### With the command line and a password

You need Node.js 24 or later and [pnpm](https://pnpm.io).

```sh
git clone https://github.com/mimukit/notaloy && cd notaloy/web
pnpm install
pnpm exec wrangler login
pnpm run deploy
pnpm exec wrangler secret put APP_PASSWORD
```

The last command asks for the password. It is not in the history of your shell. Then give the app an address: use [your own domain](#use-your-own-domain), or change `workers_dev` to `true` in `wrangler.jsonc` and run `pnpm run deploy` again.

### With Cloudflare Access

The steps use `notes.example.com` as the address and `your-team` as the Zero Trust team name. Do not commit your own values, and leave `workers_dev` at `false`.

**1. Deploy the Worker** with the commands above, without the last one. The Worker has no address yet, and refuses every request until step 5.

**2. Let Access use GitHub.** Protect the GitHub account with a passkey first, because it opens your notes.

1. In GitHub, open **Settings**, **Developer Settings**, **OAuth Apps**, and select **New OAuth app**.
2. Enter `https://your-team.cloudflareaccess.com` as the homepage URL.
3. Enter `https://your-team.cloudflareaccess.com/cdn-cgi/access/callback` as the redirect URI.
4. Register the app, and generate a client secret.
5. In the Cloudflare dashboard, open **Zero Trust**, **Integrations**, **Identity providers**.
6. Add **GitHub**, and enter the client ID and the client secret.

**3. Create the Access application.** Set the rule on the hostname. Do not turn on Access for the whole Worker, because that rule blocks WebSockets with a 403 error.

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

**4. Connect the domain** as in the next section. Check in the same place that `workers.dev` and **Preview URLs** are off. `wrangler.jsonc` turns both off on each deployment.

**5. Tell the Worker about the login.** In the **Settings** of the Worker, add two variables of the type text:

| Name | Value |
|---|---|
| `TEAM_DOMAIN` | `https://your-team.cloudflareaccess.com` |
| `POLICY_AUD` | The AUD tag from step 3 |

The Worker checks the signed token of Access on each request.

### Use your own domain

1. Open **Workers & Pages**, and select the Worker.
2. Open **Settings**, **Domains & Routes**, and select **Add**, then **Custom Domain**.
3. Enter a name such as `notes.example.com`.
4. Turn on **Always Use HTTPS** in the SSL/TLS settings of the domain.

The hostname becomes public in the certificate logs. This does not open the app.

## Check the first deployment

Do this with test notes, before you write real ones.

1. **Login:** open the address on a phone and on a computer, and sign in. The menu behind the three dots says who is signed in.
2. **No login:** open the address in a private window. You see a sign-in page and nothing of the app. With Access, also check that the old `workers.dev` address does not answer.
3. **Save:** write a note on the phone. Wait for "Saved", and reload the page.
4. **Live updates:** open the note on both devices, and type on one. The text appears on the other in some seconds without a reload. If it does not, look for a rule of Access on the whole Worker, because such a rule blocks WebSockets.
5. **History:** change the note again after 10 minutes, and open **History** in the menu.
6. **Restore:** restore the older version there. Then delete the note, and bring it back from **Recently deleted**.
7. **Download:** select **Download all notes**, and open the zip.
8. **Emergency restore:** try it once with the test notes, as [below](#emergency-restore).

## Update to a new version

[Download all notes](#backup) first. Your notes and settings stay during an update.

After the command line, run this in `notaloy/web`:

```sh
git pull
pnpm install
pnpm run deploy
```

After the button, you have a copy of the code without a link to this repository. Clone your copy, and run this in it:

```sh
git fetch https://github.com/mimukit/notaloy main
git restore --source FETCH_HEAD:web --staged --worktree -- . ':!wrangler.jsonc'
git diff HEAD:wrangler.jsonc FETCH_HEAD:web/wrangler.jsonc
```

The second command takes the new files and replaces your own changes, except in `wrangler.jsonc`. The third shows what is new in that file. Copy it by hand, but keep your `name` and `workers_dev`. Then commit and push, and Cloudflare deploys.

A deployment keeps what you set in the dashboard:

- **Domain:** `wrangler.jsonc` has no `routes`. Cloudflare's [documentation](https://developers.cloudflare.com/workers/wrangler/configuration/#source-of-truth) tells you to leave them out when you manage the domain in the dashboard.
- **Variables:** `keep_vars` is on. Without it, Wrangler overrides the variables of the dashboard.
- **Secrets:** Wrangler never deletes a secret during a deployment.

Look at the domain after your first two deployments, because this was read in the documentation and not tested on a real account.

## Limits of the free plan

Read on 2026-12-31 in Cloudflare's pages about [Workers](https://developers.cloudflare.com/workers/platform/limits/) and [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/). The numbers are for your whole account.

| Limit | What it means here |
|---|---|
| 100,000 requests to Workers on a day | Each save, search and file of the page is one |
| 100,000 requests to Durable Objects on a day | Each save or search is one, and with the password login each request has one more |
| 5 million read rows on a day | Opening the list reads about 2 rows for each note. With 1,000 notes, that is about 2,500 times |
| 100,000 written rows on a day | A usual save writes 2. [Storage](#storage) has a calculation for heavy use |
| 1 GB for one object | Notes with their history |

After a limit, the app answers with an error until midnight UTC. Unsent text stays in the browser. Anybody who knows the address can use up the requests, also without a login. Nobody gets in that way.

## Lost phone

### With the password

1. Sign in on another device.
2. Open the menu, and select **Sign-ins and tokens**.
3. Select **End** beside the phone. If you do not know which one it is, select **Sign out everywhere**.
4. Look at the list of tokens, and select **Revoke** beside each one that you do not know. **Sign out everywhere** does not end tokens, and whoever had the phone could make one that works without an end. If you are not sure, [change the password](#change-the-password). This ends all tokens and all sessions.
5. If the phone knows the password, for example in its password manager, [change the password](#change-the-password).

### With Cloudflare Access

1. Open **Zero Trust**, **Access controls**, **Applications**, and edit the application.
2. Select **Revoke existing tokens**. This signs out every device from this app.
3. Open **Team & Resources**, **Users**, select your user, and then **Action**, **Revoke**. This ends the global session. Otherwise the phone gets a new token without a login.
4. In GitHub, open **Settings**, **Sessions**, and end the session of the phone. Otherwise the phone can sign in again through GitHub.
5. Sign in again on your other devices. Access can refuse this for up to one minute.

### What the phone still has

A session that you end is refused from the next request on. With the password, its live connection closes at the same moment. With Access, or after a new password, it can stay for at most 15 minutes. Over it the page hears only the IDs and versions of changed notes, and no text. The note that is on the screen stays there until the page is closed, and so does text that was not sent.

### Change the password

Run `pnpm exec wrangler secret put APP_PASSWORD`, or edit the secret in the **Settings** of the Worker. The new password ends every session and every token at once. Sign in again, and make new tokens.

## Programs without a browser

A program, such as the Mac app later, uses a token of its own. It can read and change all notes, but it cannot make tokens, end sessions, open a WebSocket or start an emergency restore.

- **With the password:** open the menu, select **Sign-ins and tokens**, enter a name, and select **Make a token**. Copy it at once, because the server keeps only a hash of it. The program sends it as `Authorization: Bearer TOKEN`. **Revoke** ends it at once.
- **With Cloudflare Access:** create a service token in **Access controls**, **Service credentials**, **Service Tokens**. Then add a second policy to the application, with the action **Service Auth** and only this token.

## Backup

Select **Download all notes** in the menu once a week, and before each update. Keep the last few zip files on a device of your own. The zip has one `.md` file for each note, with exactly the bytes that you wrote. Deleted notes and old versions are not in it. Neither is text that is not sent yet.

To bring notes back, unpack the zip, select **Upload notes**, and choose the files. Each file becomes a new note:

- **What stays:** the whole text.
- **What is lost:** the history, the ID, so old links do not work, and the dates. Each note has the date of the upload.
- **What to watch for:** an upload never replaces a note. A note that is still there is then there twice.

## Emergency restore

Use this only when many notes are damaged. For one note, use its **History** or **Recently deleted**.

Cloudflare can take the whole database back to any time in the [last 30 days](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#pitr-point-in-time-recovery-api). All notes go back together, and everything after that time is gone. Neither the dashboard nor Wrangler can start this, so the app has a request for it. Only a signed-in person can send it, and never a token.

> [!WARNING]
> This is not yet tested on a deployed copy, and it does not work in local development. Try it once with test notes.

1. **Download all notes.** Do this first, also when some are damaged. It is the only copy of what you wrote after the time that you go back to.
2. Close the app on every other device, and wait until this one says "Saved".
3. Open the app in a browser on a computer, and open its developer console.
4. Enter this with your own time and time zone. `+01:00` means one hour ahead of UTC, and `Z` in its place means UTC.

   ```js
   await (await fetch("/api/emergency-restore", {
     method: "POST",
     body: JSON.stringify({ to: "2026-12-30T18:00:00+01:00", confirm: "take back all notes" }),
   })).json()
   ```

5. Keep the answer. `undo` is a bookmark that takes this restore back: send the same request with it as `to`. If the answer has `error`, nothing was changed.
6. Wait 10 seconds. Reload the page, sign in again if it asks, and check your notes.
7. **With the password: [change it](#change-the-password) now.** The restore also brings back the sessions and tokens of that time, also one that you ended since. The new password ends them all. With Access there is nothing to do, because its logins are not in this database.
8. Reload every page that was still open. Such a page can bring back the text that it shows, as a new note or as a copy.
9. Upload the files from step 1 that you miss.

A page that was offline can show an older text without a message when two devices wrote the same note. The zip from step 1 has the newer one.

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

`pnpm run dev --login password` starts the built-in login instead, with the password `local test password`. `--login none` starts a Worker that refuses everything.

## Built-in login

`src/worker/password.ts` holds the rules, and `src/worker/logins.ts` stores what they need. They run only without a setting of Access.

- **Password:** the secret `APP_PASSWORD`, with at least 15 characters. A shorter one counts as no login. It is compared as a keyed hash in constant time. Spaces at its ends do not count.
- **No slow hash for a sign-in:** a slow hash protects a stored password, and this one is not stored. The limit on wrong passwords protects against guessing, and a Worker on the free plan has only 10 ms of CPU time. One slow value is stored to notice a new password. The Durable Object makes it, only after a right password, and it may use 30 seconds.
- **Session:** 256 random bits in the cookie `__Host-session`, for 30 days from the sign-in. The server stores only an HMAC with the password as its key. So a new password makes every old cookie and token useless, also one that an emergency restore brings back.
- **`SameSite=Lax`:** a link from another program opens the app. No `GET` request changes anything, and each write needs the right `Origin`, also the sign-in and the sign-out.
- **Wrong passwords:** one address has 5, and then one more every 3 minutes. A network of IPv6 (`/64`) counts as one address, and so do all requests without an address. All addresses together have 100, and then one more every 10 seconds. That is at most 8,740 guesses on the first day.
- **While the limit is reached**, the right password is refused too. Who is signed in notices nothing. An attacker with many addresses can keep the common limit full and so stop new sign-ins. One computer with a large IPv6 network is enough for that, because such a network has many `/64` parts. New sign-ins stop only while the attack goes on: 10 seconds later the next one works. In that case, use a browser that is still signed in, or set up Access.
- **A request that arrives slowly:** the Worker checks the login when the headers arrive, and the body can come much later. So the object checks it again in the moment of each write, search, token, end of a login and emergency restore. A session or token that you ended in between does nothing more. With Access, the object checks that the time of the login is not over.
- **Stored addresses:** only of wrong passwords, for about an hour. No log has a password, a cookie, a token or an address.
- **Cost:** each request of the app or a file asks the object one more time, reads 1 row, and writes 1 row at most once an hour for "used". A cookie of a wrong form does not reach the object. A wrong password writes 2 rows.

## API

`src/shared/api.ts` has the types of all answers. Every address needs the login, and a write also needs the right [`Origin`](#origin). All values are JSON.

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
| `GET /api/me` | | Says who is signed in |
| `POST /api/emergency-restore` | `to`, `confirm` | Takes everything back, see [Emergency restore](#emergency-restore). Only for a person |

These exist only for a person with the built-in login. Everybody else gets 404.

| Request | Body | What it does |
|---|---|---|
| `GET /api/logins` | | Lists the sessions and tokens |
| `POST /api/logins` | `name` | Makes a token and shows it once |
| `POST /api/logins/ID/end` | | Ends a session or a token |
| `POST /api/logins/end` | | Ends all sessions and no token |
| `POST /api/sign-out` | | Ends this session |

### Origin

The Worker refuses a write or a WebSocket from another site. It compares the `Origin` header with its own address. A browser always sends this header with such requests. A program with a token may leave it out, because no browser holds its token. A person without the header is refused. A token cannot open a WebSocket at all.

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
| 403 | `signed-out`: the login ended before the body of the request arrived. Nothing was done |
| 413 | `too-large`: a note has at most 1,000,000 bytes of UTF-8 |
| 500 | `failed`: nothing was done, or the answer was lost. Send the same request again |

The restore has two codes of its own: 400 `too-old`, and 501 `no-recovery` when Cloudflare refuses it. A token gets 403 `persons-only` there.

Before the login, the Worker answers in plain text: 403 without a valid login, and 503 when no login is set up.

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
- **Ended login:** a redirect, 401, 403 or a page of HTML means that the login ended. The text stays, and the page shows a link that signs in again. The message goes away when a request works again, for example after a sign-in in another tab.
- **A note that the server lost**, for example in an emergency restore, becomes a new note, and the address of the page changes to the new ID. This also happens to a text that was saved before: when the server has no such note or only an older version, the page sends its text again. Beside an older text it becomes a conflict copy. All tabs and devices with the same text use the same `save` ID, so they make one note.
- **A note that is deleted** stays on the screen with a message. A change of its text brings it back.
- **A text that cannot be saved:** a text that the server can never take stays in the browser until the user changes it, and the page says why.
- **A browser that does not keep text:** the page says "kept in this browser" only after the browser confirmed it. A store that fails, or that does not answer in 1 second, counts as not kept. The page says so, also for a note that the user has left, and the browser warns before the page closes.
- **A new note** has an address that starts with `#new-` until the server gives it an ID. The tab remembers in `sessionStorage` which ID it got, so that Back finds it. This is only a pair of random IDs, and it ends with the tab.
- **Sign out**, also everywhere, works only when no tab has unsent text. So it removes nothing, and no text or title of a note stays in the browser.

Two limits: Safari can delete the data of a site after 7 days of use without a visit to it, also unsent text. And when an answer to a new note is lost, the list can show the note twice until the page has sent its request again.

## Live updates

An open page has a WebSocket. After each write, the server sends the ID and the new version of the note over it, and never a part of the note. The page then reads the note and its list as usual, with the login and with the rules of the section above. So a live change never replaces unsent text, and it waits for the end of a composition. The history screen keeps the version that the user looks at, and a message says that the note changed.

- **Who may listen:** only a person with a login, from the page's own address. A token is refused. A program asks for `changes` when it needs them.
- **How long:** a WebSocket ends at once when its session of the built-in login is ended. It also ends when the login of its page ends, and after 15 minutes at the latest. The page then connects again and passes the login check again. The end is stored with the WebSocket, so it also holds when the server was not in memory.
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
