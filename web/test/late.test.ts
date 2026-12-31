// The Worker checks the login when the headers of a request arrive. The body can come much later, and the login can end
// in between. So the object checks again in the moment of each action.
import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, expect, test, vi } from "vitest";
import type { LoginEntry, NewToken, Written } from "../src/shared/api";
import { DEVICE, PERSON } from "./access";
import { ask, HOME } from "./ask";
import { post, signIn, visit, withPassword } from "./password";

afterEach(async () => {
  vi.useRealTimers();
  await reset();
});

const notebook = () => env.NOTEBOOK.getByName("notebook");
const everything = () =>
  runInDurableObject(notebook(), (_, { storage: { sql } }) =>
    ["notes", "note_versions", "removed_notes", "answers", "logins"].map((table) => sql.exec(`SELECT * FROM ${table}`).toArray()),
  );

/** A request whose body arrives only after `meanwhile`. The Worker asks for the body when the login check is over. */
function late(method: string, body: object, meanwhile: () => Promise<unknown>): RequestInit {
  const pull = async (controller: ReadableStreamDefaultController) => {
    await meanwhile();
    controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));
    controller.close();
  };
  return { method, body: new ReadableStream({ pull }, { highWaterMark: 0 }) };
}

/** Every request with a body, for two notes. The second one is deleted. */
function requests([one, two]: Written[], first: number): [method: string, path: string, body: object][] {
  const save = () => ({ save: crypto.randomUUID() });
  const { version: base } = one!;
  return [
    ["POST", "/api/notes", { ...save(), text: "new" }],
    ["PUT", `/api/notes/${one!.id}`, { ...save(), base, text: "changed" }],
    ["POST", `/api/notes/${one!.id}/delete`, { ...save(), base }],
    ["POST", `/api/notes/${two!.id}/restore`, save()],
    ["POST", `/api/notes/${one!.id}/versions/${first}/restore`, { ...save(), base }],
    ["POST", "/api/search", { words: "secret" }],
  ];
}
const FOR_PERSONS: [string, string, object][] = [["POST", "/api/emergency-restore", { to: new Date(Date.now() - 60_000).toISOString(), confirm: "take back all notes" }]];

async function start(send: (path: string, body: object, method?: string) => Promise<Response>) {
  const write = async (path: string, body: object, method = "POST") => (await (await send(path, { save: crypto.randomUUID(), ...body }, method)).json()) as Written;
  const first = await write("/api/notes", { text: "secret" });
  const one = await write(`/api/notes/${first.id}`, { base: first.version, text: "secret again" }, "PUT");
  const other = await write("/api/notes", { text: "gone" });
  const two = await write(`/api/notes/${other.id}/delete`, { base: other.version });
  return requests([one, two], first.version);
}

/** Stands in for Cloudflare's recovery. */
async function recovery() {
  const restore = vi.fn(async () => "undo");
  await runInDurableObject(notebook(), (object) => void (object.recovery = { getBookmarkForTime: async () => "bookmark", onNextSessionRestoreBookmark: restore, restart: () => {} }));
  return restore;
}

test("a session that ends before the body arrives does nothing more", async () => {
  const owner = await signIn();
  const restore = await recovery();
  const all = await start((path, body, method) => post(path, body, { cookie: owner, method }));
  for (const [method, path, body] of [...all, ...FOR_PERSONS, ["POST", "/api/logins", { name: "Thief" }] as const]) {
    const phone = await signIn();
    const { session } = (await (await visit("/api/me", { cookie: phone })).json()) as { session: string };
    let before: unknown;
    const answer = await visit(path, {
      cookie: phone,
      ...late(method, body, async () => {
        await post(`/api/logins/${session}/end`, {}, { cookie: owner });
        before = await everything();
      }),
    });
    expect([path, answer.status, await answer.json()]).toEqual([path, 403, { error: "signed-out", message: "Sign in first." }]);
    expect(await everything()).toEqual(before);
  }
  expect(restore).not.toHaveBeenCalled();
});

test("a token that is revoked before the body arrives does nothing more", async () => {
  const cookie = await signIn();
  const all = await start((path, body, method) => post(path, body, { cookie, method }));
  for (const [method, path, body] of all) {
    const { id, token } = (await (await post("/api/logins", { name: "Mac" }, { cookie })).json()) as NewToken;
    const answer = await visit(path, { token, ...late(method, body, () => post(`/api/logins/${id}/end`, {}, { cookie })) });
    expect([path, answer.status]).toEqual([path, 403]);
  }
});

test("with Cloudflare Access, a login whose time is over before the body arrives does nothing more", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
  const restore = await recovery();
  const headers = { Origin: HOME };
  const all = await start((path, body, method) => ask(path, { as: PERSON, method, headers, body: JSON.stringify(body) }));
  const before = await everything();
  for (const [method, path, body] of [...all, ...FOR_PERSONS]) {
    for (const as of path === "/api/emergency-restore" ? [PERSON] : [PERSON, DEVICE]) {
      // The token of the test is good for one minute.
      const answer = await ask(path, { as, headers, ...late(method, body, async () => void vi.setSystemTime(Date.now() + 61_000)) });
      expect([path, answer.status]).toEqual([path, 403]);
    }
  }
  expect(await everything()).toEqual(before);
  expect(restore).not.toHaveBeenCalled();
});

test("a session that ends between the login check and the action cannot end other logins", async () => {
  const owner = await signIn();
  const { logins } = (await (await visit("/api/logins", { cookie: owner })).json()) as { logins: LoginEntry[] };
  for (const path of [`/api/logins/${logins[0]!.id}/end`, "/api/logins/end", "/api/sign-out"]) {
    const phone = await signIn();
    const real = notebook();
    const visitor = async (...asked: Parameters<typeof real.visitor>) => {
      const found = await real.visitor(...asked);
      await post(`/api/logins/${found!.session}/end`, {}, { cookie: owner });
      return found;
    };
    const slow = new Proxy(real, { get: (_, name: keyof typeof real) => (name === ("visitor" as never) ? visitor : (...asked: never[]) => (real[name] as (...asked: never[]) => unknown)(...asked)) });
    const answer = await post(path, {}, { cookie: phone, env: { ...withPassword(), NOTEBOOK: { getByName: () => slow } as never } });
    expect([path, answer.status]).toEqual([path, 403]);
    expect((await visit("/api/me", { cookie: owner })).status).toBe(200);
  }
});
