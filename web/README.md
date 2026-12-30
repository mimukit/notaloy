# Notaloy web app

A Cloudflare Worker with one Durable Object. It serves a page to one person, who signs in through Cloudflare Access.

**Not finished.** It has the login and the editor module, but it keeps no notes yet. The [plan](../docs/plans/0003-plan-web-app-durable-object-2026-12-30.md) lists what comes next.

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

The Worker has no development mode without a login. `pnpm run dev` starts a small local server in front of it. That server signs a test token for each request, as Cloudflare Access does. The Worker itself is on port 8788 and refuses a request without a token.

`markdown/` holds the Markdown rules of the Mac app as WebAssembly. `scripts/wasm.sh` in the root of the repository makes it.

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

1. Open `https://notes.example.com` on a phone. After the login with GitHub, the page says who is signed in.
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

A page that is open on the phone can keep its live connection for a while. It cannot load or save anything after its tokens end.

To sign out on the device itself, open `https://notes.example.com/cdn-cgi/access/logout`.

## Programs without a browser

A program, such as the Mac app later, uses a service token of Access. Create it in **Access controls**, **Service credentials**, **Service Tokens**. Then add a second policy to the application, with the action **Service Auth** and only this token.

The Worker refuses a write or a WebSocket from another site. It compares the `Origin` header with its own address. A browser always sends this header with such requests. A service token without the header is accepted, because a program does not send it and no browser holds the token. A person without the header is refused.
