import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, expect, test, vi } from "vitest";
import type { Written } from "../src/shared/api";
import { DEVICE, PERSON } from "./access";
import { ask, HOME, WHO } from "./ask";
import { post, signIn } from "./password";

afterEach(() => reset());

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const BOOKMARK = "0000007b-0000b26e-00001538-0c3e87bb37b3db5cc52eedb93cd3b96b";
const UNDO = "0000007c-00000000-00001538-0c3e87bb37b3db5cc52eedb93cd3b96b";
const confirm = "take back all notes";
const ago = (time: number) => new Date(Date.now() - time).toISOString();
const notebook = () => env.NOTEBOOK.getByName("notebook");
const start = (body: object, as: typeof PERSON | typeof DEVICE = PERSON, headers: Record<string, string> = { Origin: HOME }) =>
  ask("/api/emergency-restore", { as, method: "POST", headers, body: JSON.stringify(body) });

/** Stands in for Cloudflare's recovery, which a local machine does not have. */
async function withRecovery() {
  const calls: unknown[] = [];
  await runInDurableObject(notebook(), (object) => {
    object.recovery = {
      getBookmarkForTime: async (time) => (calls.push(["time", time]), BOOKMARK),
      onNextSessionRestoreBookmark: async (bookmark) => (calls.push(["restore", bookmark]), UNDO),
      restart: () => void calls.push("restart"),
    };
  });
  return calls;
}

test("a person goes back to a time, and gets the bookmark that undoes it before the object ends", async () => {
  const calls = await withRecovery();
  const to = ago(2 * DAY);
  const answer = await start({ to, confirm });
  expect([answer.status, await answer.json()]).toEqual([200, { undo: UNDO }]);
  expect(calls).toEqual([["time", Date.parse(to)], ["restore", BOOKMARK]]);
  // The restore would take this text back, so the server does not say that it is saved.
  expect(await notebook().create(WHO, "save-000000000001", "too late")).toEqual({ error: "failed" });
  for (let tries = 0; calls.length < 3 && tries < 300; tries++) await scheduler.wait(10);
  expect(calls.at(-1)).toBe("restart");
});

test("the bookmark undoes it with the same request", async () => {
  const calls = await withRecovery();
  expect((await start({ to: UNDO, confirm })).status).toBe(200);
  expect(calls).toEqual([["restore", UNDO]]);
});

test("a program and another site cannot start it, with both logins", async () => {
  const calls = await withRecovery();
  const good = { to: ago(DAY), confirm };
  expect((await start(good, DEVICE, {})).status).toBe(403);
  expect((await start(good, PERSON, { Origin: "https://evil.example" })).status).toBe(403);
  expect((await start(good, PERSON, {})).status).toBe(403);
  expect((await ask("/api/emergency-restore", { as: PERSON })).status).toBe(405);
  expect((await ask("/api/emergency-restore", { method: "POST", headers: { Origin: HOME }, body: JSON.stringify(good) })).status).toBe(403);
  const cookie = await signIn();
  const { token } = (await (await post("/api/logins", { name: "Mac" }, { cookie })).json()) as { token: string };
  expect((await post("/api/emergency-restore", good, { token })).status).toBe(403);
  expect(calls).toEqual([]);
  expect((await post("/api/emergency-restore", good, { cookie })).status).toBe(200);
});

test("without the exact words and a clear time in the last 30 days nothing happens", async () => {
  const calls = await withRecovery();
  const to = ago(DAY);
  for (const body of [{ to }, { to, confirm: true }, { to, confirm: "yes" }, { confirm }]) expect((await start(body)).status).toBe(400);
  for (const wrong of [Date.now() - DAY, "yesterday", "2026-12-30", "2026-12-30T10:00", "2026-13-45T10:00:00Z", "x-y-z-w", ago(30 * DAY + HOUR), ago(-HOUR)]) {
    expect([wrong, (await start({ to: wrong, confirm })).status]).toEqual([wrong, 400]);
  }
  expect(calls).toEqual([]);
});

test("where the recovery does not work, the answer says so and the notes stay", async () => {
  const { id } = (await notebook().create(WHO, "save-000000000001", "kept")) as Written;
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const answer = await start({ to: ago(DAY), confirm });
  expect([answer.status, await answer.json()]).toEqual([501, { error: "no-recovery", message: expect.stringContaining("Nothing was changed.") }]);
  expect(await notebook().read(id)).toMatchObject({ text: "kept" });
  expect(await notebook().create(WHO, "save-000000000002", "more")).toMatchObject({ outcome: "saved" });
  expect(log).not.toHaveBeenCalled();
});
