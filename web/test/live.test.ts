import { evictDurableObject, reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type News, PING, PONG, TIME_IS_UP, type Written } from "../src/shared/api";
import { DEVICE, PERSON, token } from "./access";
import { ask, HOME, WHO } from "./ask";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const START = Date.UTC(2035, 0, 5, 9, 30);
const notebook = () => env.NOTEBOOK.getByName("notebook");
const later = (time: number) => vi.setSystemTime(Date.now() + time);
const alarm = () => runInDurableObject(notebook(), (_, state) => state.storage.getAlarm());

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: START }));
afterEach(async () => {
  vi.useRealTimers();
  await reset();
});

let count = 0;
const newId = () => `save-${String(++count).padStart(12, "0")}`;
const create = (text: string, save = newId()) => notebook().create(WHO, save, text) as Promise<Written>;
/** Tries again until it works. Not `vi.waitFor`, which moves the false clock. */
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
const socket = (headers: Record<string, string> = {}) => ({ headers: { Upgrade: "websocket", ...headers } });

/** A page that listens. `seconds` is what is left of its login. */
async function listen(seconds = 30 * 24 * 60 * 60) {
  const jwt = await token(PERSON, { expires: seconds });
  const answer = await ask("/api/live", socket({ Origin: HOME, "Cf-Access-Jwt-Assertion": jwt }));
  expect(answer.status).toBe(101);
  const page = answer.webSocket!;
  const heard: unknown[] = [];
  let closed: number | null = null;
  page.addEventListener("message", ({ data }) => void heard.push(data === PONG ? data : JSON.parse(data as string)));
  page.addEventListener("close", ({ code }) => void (closed = code));
  page.accept();
  await until(() => expect(heard.shift()).toEqual({ type: "hello" }));
  return { page, heard, closed: () => closed };
}
type Page = Awaited<ReturnType<typeof listen>>;
const hears = ({ heard }: Page, news: News[]) => until(() => expect(heard).toEqual(news));
const ends = (page: Page, code: number) => until(() => expect(page.closed()).toBe(code));

test("a WebSocket is only for the page, with a login and from its own site", async () => {
  expect((await ask("/api/live", socket({ Origin: HOME }))).status).toBe(403);
  expect((await ask("/api/live", { as: PERSON, ...socket({ Origin: "https://evil.example" }) })).status).toBe(403);
  expect((await ask("/api/live", { as: PERSON, ...socket() })).status).toBe(403);
  expect((await ask("/api/live", { as: DEVICE, ...socket() })).status).toBe(403);
  expect((await ask("/api/live", { as: DEVICE, ...socket({ Origin: HOME }) })).status).toBe(403);
  expect((await ask("/api/live", { as: PERSON })).status).toBe(426);
});

test("every page hears of each change once, with its ID and version and no text", async () => {
  const pages = [await listen(), await listen()];
  const one = await create("secret words");
  const two = (await notebook().save(WHO, one.id, newId(), one.version, "two")) as Written;
  const copy = (await notebook().save(WHO, one.id, newId(), one.version, "of another device")) as Written;
  const gone = (await notebook().remove(WHO, one.id, newId(), two.version)) as Written;
  const back = (await notebook().restore(WHO, one.id, newId())) as Written;
  const old = (await notebook().restoreVersion(WHO, one.id, one.version, newId(), back.version)) as Written;
  const all = [one, two, copy, gone, back, old].map(({ id, version }): News => ({ type: "changed", id, version }));
  for (const page of pages) await hears(page, all);
});

test("a repeated save, the same text and a refusal are no news", async () => {
  const page = await listen();
  const save = newId();
  const { id, version } = await create("one", save);
  await create("one", save);
  await notebook().save(WHO, id, newId(), version, "one");
  await notebook().remove(WHO, id, newId(), 1);
  const next = await create("two");
  await hears(page, [
    { type: "changed", id, version },
    { type: "changed", id: next.id, version: next.version },
  ]);
});

test("a note that goes away after 30 days is news", async () => {
  const { id, version } = await create("one");
  await notebook().remove(WHO, id, newId(), version);
  later(30 * DAY);
  const page = await listen();
  await runDurableObjectAlarm(notebook());
  await hears(page, [{ type: "changed", id, version: START + 30 * DAY, removed: true }]);
});

test("a page that cannot be told makes no save fail", async () => {
  const pages = [await listen(), await listen()];
  await runInDurableObject(notebook(), (_, state) => {
    vi.spyOn(state.getWebSockets()[0]!, "send").mockImplementation(() => {
      throw new Error("broken");
    });
  });
  await create("one");
  await until(() => expect(pages.map(({ heard }) => heard.length).sort()).toEqual([0, 1]));
  await runInDurableObject(notebook(), (_, state) => {
    vi.spyOn(state, "getWebSockets").mockImplementationOnce(() => {
      throw new Error("broken");
    });
  });
  expect(await create("two")).toMatchObject({ outcome: "saved" });
});

test("a WebSocket ends after 15 minutes, also when the object left memory", async () => {
  const page = await listen();
  expect(await alarm()).toBe(START + 15 * MINUTE);
  await evictDurableObject(notebook());
  later(15 * MINUTE - 1);
  const { id, version } = await create("in time");
  await hears(page, [{ type: "changed", id, version }]);
  later(1);
  await runDurableObjectAlarm(notebook());
  await ends(page, TIME_IS_UP);
  // The alarm goes on with what it had to do before.
  expect(await alarm()).toBe(START + 15 * MINUTE - 1 + 31 * DAY);
});

test("a WebSocket ends with the login of its page", async () => {
  const page = await listen(60);
  const longer = await listen();
  expect(await alarm()).toBe(START + MINUTE);
  later(MINUTE);
  // It hears nothing more, also when the alarm is late.
  const { id, version } = await create("too late");
  await ends(page, TIME_IS_UP);
  await hears(longer, [{ type: "changed", id, version }]);
  expect(page.heard).toEqual([]);
  await runDurableObjectAlarm(notebook());
  expect(await alarm()).toBe(START + 15 * MINUTE);
  expect(longer.closed()).toBeNull();
});

test("the client cannot choose how long its WebSocket lives", async () => {
  await ask("/api/live", { as: PERSON, ...socket({ Origin: HOME, "Live-Until": String(START + DAY) }) });
  expect(await alarm()).toBe(START + MINUTE);
});

test("messages of a page change nothing, a ping gets its answer, and a large message ends the WebSocket", async () => {
  const page = await listen();
  for (const message of ["hello", '{"type":"changed"}', new Uint8Array(10)]) page.page.send(message);
  page.page.send(PING);
  await until(() => expect(page.heard).toEqual([PONG]));
  const { id, version } = await create("one");
  await until(() => expect(page.heard).toEqual([PONG, { type: "changed", id, version }]));
  page.page.send("x".repeat(1001));
  await ends(page, 1009);
});

test("the goodbye of a page gets its answer", async () => {
  const page = await listen();
  page.page.close(1000);
  await until(() => expect(page.closed()).not.toBeNull());
  await runInDurableObject(notebook(), (_, state) => expect(state.getWebSockets()).toEqual([]));
});

test("the end of a WebSocket does not read every remembered answer", async () => {
  for (let i = 0; i < 20; i++) await create(`note ${i}`);
  await listen();
  later(15 * MINUTE);
  const read = await runInDurableObject(notebook(), async (object, { storage }) => {
    const exec = vi.spyOn(storage.sql, "exec");
    await object.alarm();
    return exec.mock.calls.length;
  });
  expect(read).toBe(0);
});
