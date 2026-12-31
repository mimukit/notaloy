import { reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LOGIN_ENDED, type LoginEntry, type NewToken, TIME_IS_UP } from "../src/shared/api";
import { browserName, senderOf } from "../src/worker/password";
import { PERSON } from "./access";
import { ask, HOME } from "./ask";
import { PASSWORD, post, send, signIn, status, visit, withPassword } from "./password";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const MONTH = 30 * 24 * HOUR;
const START = Date.UTC(2035, 0, 5, 9, 30);
const notebook = () => env.NOTEBOOK.getByName("notebook");
const later = (time: number) => vi.setSystemTime(Date.now() + time);
const sql = <T extends object>(query: string) => runInDurableObject(notebook(), (_, { storage }) => storage.sql.exec(query).toArray() as T[]);
const counted = async () => (await sql<{ sender: string }>("SELECT sender FROM wrong_passwords ORDER BY sender")).map(({ sender }) => sender);

const said: unknown[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...words) => void said.push(words));
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await reset();
  // No password, no address and no token reaches a log.
  expect(said.splice(0)).toEqual([]);
});

const logins = async (cookie: string) => ((await (await visit("/api/logins", { cookie })).json()) as { logins: LoginEntry[] }).logins;
const newToken = async (cookie: string, name = "Mac app") => (await (await post("/api/logins", { name }, { cookie })).json()) as NewToken;

// Which login counts

test("without a login setting every request is refused, also a sign-in", async () => {
  for (const password of [undefined, "", "   "]) {
    const none = { ...withPassword(), APP_PASSWORD: password };
    for (const path of ["/", "/main.js", "/api/me"]) expect(await status(path, { env: none })).toBe(503);
    expect((await send(password ?? "", { env: none })).status).toBe(503);
  }
});

test("a short password is refused as a setting, with a message that does not show it", async () => {
  const short = withPassword("fourteen chars");
  const answer = await visit("/", { env: short });
  expect(answer.status).toBe(503);
  const text = await answer.text();
  expect(text).toContain("at least 15 characters");
  expect(text).not.toContain("fourteen");
  expect((await send("fourteen chars", { env: short })).status).toBe(503);
  expect((await send("fifteen letters", { env: withPassword("fifteen letters") })).status).toBe(303);
});

test("beside Cloudflare Access the password opens nothing, also when Access is not complete", async () => {
  const cookie = await signIn();
  const both = { ...env, APP_PASSWORD: PASSWORD };
  expect((await send(PASSWORD, { env: both as never })).status).toBe(403);
  expect(await status("/api/me", { cookie, env: both as never })).toBe(403);
  expect(await (await visit("/", { env: both as never })).text()).toBe("Sign in first.");
  expect((await ask("/api/me", { as: PERSON }, both)).status).toBe(200);
  for (const half of [{ TEAM_DOMAIN: undefined }, { POLICY_AUD: undefined }, { TEAM_DOMAIN: "not an address" }]) {
    const bindings = { ...both, ...half } as never;
    expect((await send(PASSWORD, { env: bindings })).status).toBe(503);
    expect(await status("/api/me", { cookie, env: bindings })).toBe(503);
  }
});

// Signing in

test("before the login there is only the sign-in page", async () => {
  const page = await visit("/");
  expect([page.status, page.headers.get("Cache-Control")]).toEqual([200, "no-store"]);
  expect(page.headers.get("Content-Security-Policy")).toMatch(/^default-src 'none'; style-src 'nonce-[\w-]+'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'$/);
  expect(page.headers.get("Strict-Transport-Security")).toBe("max-age=31536000");
  const html = await page.text();
  expect(html).toContain('autocomplete="current-password"');
  expect(html).not.toMatch(/<script|src=|href=/);
  for (const path of ["/index.html", "/main.js", "/style.css", "/markdown.wasm", "/nothing", "/?a", "/api/me", "/api/logins", "/api/live"]) {
    const answer = await visit(path);
    if (path === "/?a") expect(await answer.text()).toContain("<form");
    else expect([path, answer.status, await answer.text()]).toEqual([path, 403, "Sign in first."]);
  }
});

test("the right password gives a safe cookie for a month, and goes only to the app", async () => {
  const answer = await visit("/?next=https://evil.example", { method: "POST", body: new URLSearchParams({ password: PASSWORD, next: "https://evil.example" }) });
  expect([answer.status, answer.headers.get("Location"), answer.headers.get("Cache-Control")]).toEqual([303, "/", "no-store"]);
  const cookie = answer.headers.get("Set-Cookie")!;
  expect(cookie).toMatch(/^__Host-session=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000$/);
  const me = await (await visit("/api/me", { cookie: `other=1; ${cookie.split(";")[0]}; more=2` })).json();
  expect(me).toEqual({ kind: "person", name: "Browser on an unknown system", session: expect.any(String) });
});

test("only hashes of cookies and tokens are stored, and no password", async () => {
  const cookie = await signIn();
  const { token } = await newToken(cookie);
  const stored = JSON.stringify([await sql("SELECT * FROM logins"), await runInDurableObject(notebook(), (_, { storage }) => [...storage.kv.list()].map(([key, value]) => [key, JSON.stringify(value)]))]);
  expect(stored).toContain("Mac app");
  for (const secret of [cookie.split("=")[1]!, token, token.split("_")[1]!, PASSWORD]) expect(stored).not.toContain(secret);
});

test("a wrong password opens nothing and says so", async () => {
  for (const wrong of ["", "four plain test word", `${PASSWORD}s`, PASSWORD.toUpperCase()]) {
    const answer = await send(wrong, { address: `192.0.2.${wrong.length}` });
    expect([answer.status, answer.headers.get("Set-Cookie"), answer.headers.get("Cache-Control")]).toEqual([403, null, "no-store"]);
    expect(await answer.text()).toContain('role="alert">This password is wrong.');
  }
  expect((await send("x".repeat(20_000))).status).toBe(413);
});

test("spaces at the ends and the form of a letter make no difference", async () => {
  const bangla = withPassword(" আমার বাড়ি অনেক দূরে\n");
  const other = "আমার বাড়ি অনেক দূরে".normalize("NFD");
  expect((await send(other, { env: bangla })).status).toBe(303);
});

test("a sign-in or sign-out from another site is refused, and does not count as an attempt", async () => {
  for (const origin of ["https://evil.example", "null"]) expect((await send(PASSWORD, { headers: { Origin: origin } })).status).toBe(403);
  const bare = await ask("/", { method: "POST", body: new URLSearchParams({ password: PASSWORD }) }, withPassword());
  expect([bare.status, bare.headers.get("Set-Cookie")]).toEqual([403, null]);
  expect(await counted()).toEqual([]);
  const cookie = await signIn();
  for (const path of ["/api/sign-out", "/api/logins/end", "/api/logins"]) {
    expect((await post(path, { name: "x" }, { cookie, headers: { Origin: "https://evil.example" } })).status).toBe(403);
  }
  expect(await status("/api/me", { cookie })).toBe(200);
});

test("nothing is answered without encryption", async () => {
  const request = new Request("http://notes.example.com/?a=b", { method: "POST", body: "password=x", headers: { Origin: "http://notes.example.com" } });
  const { default: worker } = await import("../src/worker/index");
  const answer = await worker.fetch(request as Parameters<typeof worker.fetch>[0], withPassword());
  expect([answer.status, answer.headers.get("Location")]).toEqual([308, "https://notes.example.com/?a=b"]);
});

// Sessions

test("a session ends after a month on the server, and its row goes away", async () => {
  const cookie = await signIn();
  later(MONTH - 1);
  expect(await status("/api/me", { cookie })).toBe(200);
  later(1);
  expect(await status("/api/me", { cookie })).toBe(403);
  expect(await sql("SELECT id FROM logins")).toHaveLength(1);
  expect(await runDurableObjectAlarm(notebook())).toBe(true);
  expect(await sql("SELECT id FROM logins")).toEqual([]);
});

test("a new password ends every session and token, also when their rows are still there", async () => {
  const cookie = await signIn();
  const { token } = await newToken(cookie);
  const next = withPassword("another set of words");
  expect(await sql("SELECT id FROM logins")).toHaveLength(2);
  expect(await status("/api/me", { cookie, env: next })).toBe(403);
  expect(await status("/api/me", { token, env: next })).toBe(403);
  const fresh = await signIn({ env: next, password: "another set of words" });
  expect(await sql("SELECT id FROM logins")).toHaveLength(1);
  expect(await status("/api/me", { cookie: fresh, env: next })).toBe(200);
});

test("browsers that sign in at the same time do not end each other, also with a new password", async () => {
  // Directly in the object, so that all of them wait for the slow hash together.
  const together = (password: string, names: string[]) =>
    runInDurableObject(notebook(), (object) => Promise.all(names.map((name) => object.signIn(password, "192.0.2.1", `hash of ${name}`, name))));
  const signedIn = async () => (await sql<{ name: string }>("SELECT name FROM logins ORDER BY name")).map(({ name }) => name);
  await together(PASSWORD, ["a", "b", "c"]);
  expect(await signedIn()).toEqual(["a", "b", "c"]);
  await together("another set of words", ["d", "e", "f"]);
  expect(await signedIn()).toEqual(["d", "e", "f"]);
});

test("sign out ends this session only, and removes the cookie", async () => {
  const [one, two] = [await signIn(), await signIn()];
  const answer = await post("/api/sign-out", {}, { cookie: one });
  expect(answer.headers.get("Set-Cookie")).toBe("__Host-session=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0");
  expect(await status("/api/me", { cookie: one })).toBe(403);
  expect(await status("/api/me", { cookie: two })).toBe(200);
});

test("a person sees the sessions and ends one, or all of them without the tokens", async () => {
  const phone = await signIn({ headers: { "User-Agent": "Mozilla/5.0 (Linux; Android 16) Chrome/150 Mobile Safari/537" } });
  later(HOUR);
  const mac = await signIn({ headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/27 Safari/605" } });
  const { token } = await newToken(mac);
  const list = await logins(mac);
  expect(list.map(({ kind, name, createdAt }) => [kind, name, createdAt])).toEqual(
    expect.arrayContaining([["person", "Chrome on Android", START], ["person", "Safari on Mac", START + HOUR], ["device", "Mac app", START + HOUR]]),
  );
  expect(JSON.stringify(list)).not.toMatch(/hash/);
  await post(`/api/logins/${list.find(({ name }) => name === "Chrome on Android")!.id}/end`, {}, { cookie: mac });
  expect(await status("/api/me", { cookie: phone })).toBe(403);
  const other = await signIn();
  expect(await (await post("/api/logins/end", {}, { cookie: mac })).json()).toEqual({ ended: 2 });
  for (const cookie of [mac, other]) expect(await status("/api/me", { cookie })).toBe(403);
  expect(await status("/api/me", { token })).toBe(200);
});

// Wrong passwords

const guess = (address: string, password = "wrong") => send(password, { address });

test("after 5 wrong passwords an address waits, also with the right one, and no other address does", async () => {
  for (let i = 0; i < 5; i++) expect((await guess("192.0.2.7")).status).toBe(403);
  const refused = await guess("192.0.2.7", PASSWORD);
  expect([refused.status, refused.headers.get("Retry-After"), refused.headers.get("Set-Cookie")]).toEqual([429, "180", null]);
  expect(await refused.text()).toContain("Too many wrong passwords. Try again in 3 minutes.");
  expect((await guess("192.0.2.8", PASSWORD)).status).toBe(303);
  // Attempts during the wait do not make it longer.
  for (let i = 0; i < 20; i++) await guess("192.0.2.7");
  later(3 * MINUTE - 1);
  expect((await guess("192.0.2.7")).status).toBe(429);
  later(1);
  expect((await guess("192.0.2.7")).status).toBe(403);
  expect((await guess("192.0.2.7")).status).toBe(429);
  later(3 * MINUTE);
  expect((await guess("192.0.2.7", PASSWORD)).status).toBe(303);
  expect(await counted()).toEqual(["all"]);
});

test("many passwords at the same time do not pass the limit", async () => {
  const all = await Promise.all(Array.from({ length: 40 }, () => guess("192.0.2.7")));
  expect(all.filter(({ status }) => status === 403)).toHaveLength(5);
  expect(all.filter(({ status }) => status === 429)).toHaveLength(35);
});

test("many addresses together are slowed down, but nobody is locked out for long", async () => {
  const cookie = await signIn();
  for (let i = 0; i < 100; i++) expect((await guess(`198.51.100.${i}`)).status).toBe(403);
  const refused = await guess("192.0.2.1", PASSWORD);
  expect([refused.status, refused.headers.get("Retry-After")]).toEqual([429, "10"]);
  expect(await refused.text()).toContain("Try again in 10 seconds.");
  // Who is signed in notices nothing.
  expect(await status("/api/me", { cookie })).toBe(200);
  for (let i = 0; i < 50; i++) await guess(`203.0.113.${i}`);
  expect(await counted()).toHaveLength(101);
  later(10 * SECOND);
  expect((await guess("192.0.2.1", PASSWORD)).status).toBe(303);
  // An hour after the last one is paid, nothing is left.
  later(2 * HOUR);
  await runDurableObjectAlarm(notebook());
  expect(await counted()).toEqual([]);
});

test("one network of IPv6 is one sender, and a missing address is one too", async () => {
  const from = (address?: string) => senderOf(new Request(HOME, { headers: address === undefined ? {} : { "CF-Connecting-IP": address } }));
  expect(new Set(["2001:db8:0:1::1", "2001:0DB8::1:a:b:c:d", "2001:db8:0:1:ffff:1:2:3"].map(from))).toEqual(new Set(["2001:db8:0:1"]));
  expect([from("2001:db8::1"), from("::1"), from("::ffff:192.0.2.1"), from("192.0.2.1")]).toEqual(["2001:db8:0:0", "0:0:0:0", "192.0.2.1", "192.0.2.1"]);
  expect([from(), from("")]).toEqual(["unknown", "unknown"]);
  for (let i = 0; i < 5; i++) await guess("");
  expect((await guess("", PASSWORD)).status).toBe(429);
});

// Tokens

test("a token works as a device, without a cookie and without Origin", async () => {
  const cookie = await signIn();
  const { token } = await newToken(cookie, " Mac app ");
  expect(token).toMatch(/^notaloy_[\w-]{43}$/);
  expect(await (await visit("/api/me", { token })).json()).toEqual({ kind: "device", name: "Mac app" });
  const write = (headers: HeadersInit) => post("/api/notes", { save: crypto.randomUUID(), text: "from the Mac" }, { token, headers });
  expect((await write({})).status).toBe(200);
  expect((await write({ Origin: "https://evil.example" })).status).toBe(403);
  expect(await status("/api/live", { token, headers: { Upgrade: "websocket", Origin: HOME } })).toBe(403);
});

test("a token cannot make or end logins, start an emergency restore, or take the place of a cookie", async () => {
  const cookie = await signIn();
  const { token, id } = await newToken(cookie);
  expect(await status("/api/logins", { token })).toBe(404);
  for (const path of ["/api/logins", "/api/logins/end", `/api/logins/${id}/end`, "/api/sign-out"]) expect((await post(path, { name: "more" }, { token })).status).toBe(404);
  expect((await post("/api/emergency-restore", { to: new Date(START - HOUR).toISOString(), confirm: "take back all notes" }, { token })).status).toBe(403);
  const key = cookie.split("=")[1]!;
  for (const wrong of [key, `notaloy_${key}`, "", token.slice(0, -1), `${token}x`]) expect(await status("/api/me", { token: wrong || " " })).toBe(403);
  expect(await status("/api/me", { cookie: `__Host-session=${token}` })).toBe(403);
  expect(await status("/api/me", { cookie: `__Host-session=${token.split("_")[1]}` })).toBe(403);
  // A bad token is not repaired by a good cookie.
  expect(await status("/api/me", { cookie, headers: { Authorization: "Bearer x" } })).toBe(403);
  expect(await logins(cookie)).toHaveLength(2);
});

test("a revoked token stops at once, and the others go on", async () => {
  const cookie = await signIn();
  const [one, two] = [await newToken(cookie, "One"), await newToken(cookie, "Two")];
  await post(`/api/logins/${one.id}/end`, {}, { cookie });
  expect(await status("/api/me", { token: one.token })).toBe(403);
  later(12 * MONTH);
  expect(await status("/api/me", { token: two.token })).toBe(200);
});

test("the name of a token is checked", async () => {
  const cookie = await signIn();
  for (const name of ["", "  ", "x".repeat(61), 5, null, "\ud800"]) expect((await post("/api/logins", { name }, { cookie })).status).toBe(400);
});

test("with Cloudflare Access there are no sessions or tokens", async () => {
  expect((await ask("/api/logins", { as: PERSON })).status).toBe(404);
  expect((await ask("/api/sign-out", { as: PERSON, method: "POST", headers: { Origin: HOME } })).status).toBe(404);
});

// WebSockets

async function until(check: () => void): Promise<void> {
  for (let tries = 0; tries < 200; tries++) {
    try {
      return check();
    } catch {
      await scheduler.wait(10);
    }
  }
  check();
}

async function listen(cookie: string) {
  const answer = await visit("/api/live", { cookie, headers: { Upgrade: "websocket" } });
  expect(answer.status).toBe(101);
  let closed: number | null = null;
  answer.webSocket!.addEventListener("close", ({ code }) => void (closed = code));
  answer.webSocket!.accept();
  return () => closed;
}

test("a WebSocket ends when its session ends, and no other one does", async () => {
  const [mine, phone] = [await signIn(), await signIn()];
  const sockets = [await listen(mine), await listen(phone), await listen(phone)];
  const { id } = (await (await visit("/api/me", { cookie: phone })).json().then((me) => ({ id: (me as { session: string }).session }))) as { id: string };
  await post(`/api/logins/${id}/end`, {}, { cookie: mine });
  await until(() => expect(sockets.map((closed) => closed())).toEqual([null, LOGIN_ENDED, LOGIN_ENDED]));
  await post("/api/logins/end", {}, { cookie: mine });
  await until(() => expect(sockets[0]!()).toBe(LOGIN_ENDED));
});

test("a WebSocket ends with the month of its session, and does not open for a session that just ended", async () => {
  const cookie = await signIn();
  later(MONTH - MINUTE);
  const closed = await listen(cookie);
  later(MINUTE);
  await runDurableObjectAlarm(notebook());
  await until(() => expect(closed()).toBe(TIME_IS_UP));
  const request = new Request(`${HOME}/api/live`, { headers: { Upgrade: "websocket", "Live-Until": String(Date.now() + HOUR), "Live-Session": crypto.randomUUID() } });
  expect((await notebook().fetch(request)).status).toBe(403);
});

// Cost

test("the login check of a request reads one row, and writes one at most once an hour", async () => {
  const cookie = await signIn();
  for (let i = 0; i < 10; i++) await newToken(cookie, `Token ${i}`);
  const cost = () =>
    runInDurableObject(notebook(), async (_, { storage }) => {
      const used = { calls: 0, read: 0, written: 0 };
      const exec = storage.sql.exec.bind(storage.sql);
      const spy = vi.spyOn(storage.sql, "exec").mockImplementation(((...query: Parameters<typeof exec>) => {
        const cursor = exec(...query);
        const rows = cursor.toArray();
        used.calls++;
        used.read += cursor.rowsRead;
        used.written += cursor.rowsWritten;
        return { toArray: () => rows };
      }) as never);
      await visit("/api/me", { cookie });
      spy.mockRestore();
      return used;
    });
  expect(await cost()).toEqual({ calls: 1, read: 1, written: 0 });
  later(HOUR);
  expect(await cost()).toMatchObject({ calls: 2, written: 1 });
  expect(await cost()).toEqual({ calls: 1, read: 1, written: 0 });
});

test("a cookie or token of a wrong form does not reach the object", async () => {
  const found = vi.fn();
  const closed = { ...withPassword(), NOTEBOOK: { getByName: () => ({ visitor: found }) } } as never;
  for (const cookie of ["", "__Host-session=", "__Host-session=short", `session=${"x".repeat(43)}`, `x__Host-session=${"x".repeat(43)}`]) expect(await status("/api/me", { cookie, env: closed })).toBe(403);
  expect(found).not.toHaveBeenCalled();
});

test("when the object does not answer, the login lets nobody in and shows no reason", async () => {
  const visitor = async () => Promise.reject(new Error("a secret reason"));
  const answer = await visit("/", { cookie: `__Host-session=${"x".repeat(43)}`, env: { ...withPassword(), NOTEBOOK: { getByName: () => ({ visitor }) } } as never });
  expect([answer.status, await answer.text()]).toEqual([500, "Something went wrong. Try again later."]);
  expect(said.splice(0)).toEqual([["A request failed:", "Error"]]);
});

test("a browser has a name that its owner knows", () => {
  expect(browserName("Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) CriOS/150 Mobile Safari/604.1")).toBe("Chrome on iPhone");
  expect(browserName("Mozilla/5.0 (Windows NT 10.0; Win64) Chrome/150 Safari/537.36 Edg/150")).toBe("Edge on Windows");
  expect(browserName("<b>")).toBe("Browser on an unknown system");
});
