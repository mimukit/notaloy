import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Changes, checkOf, LOGIN_ENDED, type News, PING, PONG, TIME_IS_UP } from "../src/shared/api";
import { Live, type Socket } from "../src/page/live";

const MINUTE = 60_000;
let sockets: FakeSocket[];
let asked: number[];
let news: [id: string, version: number][];
let caughtUp: number;
let ended: number;
/** What the server has */
let notes: Record<string, number>;
let live: Live;
/** Holds the answer to `changes` back until it is called. */
let hold: Promise<void> | null;

class FakeSocket implements Socket {
  onmessage: Socket["onmessage"] = null;
  onclose: Socket["onclose"] = null;
  readonly sent: unknown[] = [];
  readonly at = Date.now();
  closed = false;
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  says(data: News | typeof PONG) {
    this.onmessage!.call(this as never, { data: data === PONG ? data : JSON.stringify(data) } as MessageEvent);
  }
  /** The server or the network ends it. */
  ends(code = 1006) {
    this.onclose!.call(this as never, { code } as CloseEvent);
  }
}

async function changes(since: number): Promise<Changes> {
  asked.push(since);
  const all = Object.entries(notes).map(([id, version]) => ({ id, version }) as Changes["notes"][number]);
  const answer = {
    notes: all.filter(({ version }) => version > since),
    removed: [],
    number: Math.max(0, ...all.map(({ version }) => version)),
    check: await checkOf(all),
    full: since === 0,
  };
  await hold;
  return answer;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.UTC(2035, 0, 5) });
  vi.spyOn(Math, "random").mockReturnValue(1);
  [sockets, asked, news, caughtUp, ended, hold] = [[], [], [], 0, 0, null];
  notes = { a: 1, b: 2 };
  live = new Live({
    connect: () => (sockets.push(new FakeSocket()), sockets.at(-1)!),
    changes,
    onNews: (...one) => void news.push(one),
    onCaughtUp: () => void caughtUp++,
    onLoginEnded: () => void ended++,
  });
});
afterEach(() => {
  live.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const pass = (time: number) => vi.advanceTimersByTimeAsync(time);
const newest = () => sockets.at(-1)!;
/** The hash is made outside of the false clock. */
async function hello(times: number) {
  newest().says({ type: "hello" });
  await isCaughtUp(times);
}
async function isCaughtUp(times: number) {
  for (let tries = 0; tries < 200 && caughtUp < times; tries++) await scheduler.wait(5);
  expect(caughtUp).toBe(times);
}

test("the pause before a new connection grows, up to 5 minutes, and is never the same for all pages", async () => {
  live.wake();
  const pauses = async (count: number) => {
    const found: number[] = [];
    for (let i = 0; i < count; i++) {
      const before = sockets.length;
      const start = Date.now();
      newest().ends();
      while (sockets.length === before) await pass(500);
      found.push((newest().at - start) / 1000);
    }
    return found;
  };
  expect(await pauses(11)).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300]);
  vi.mocked(Math.random).mockReturnValue(0);
  expect(await pauses(1)).toEqual([150]);
  // A connection that held for some time starts from the first pause again.
  vi.mocked(Math.random).mockReturnValue(1);
  await hello(1);
  newest().says(PONG);
  await pass(35_000);
  expect(await pauses(2)).toEqual([1, 2]);
});

test("the end of its time is no failure of a connection", async () => {
  live.wake();
  for (let i = 1; i <= 5; i++) {
    newest().ends(TIME_IS_UP);
    await pass(1000);
    expect(sockets).toHaveLength(i + 1);
  }
});

test("after a break the page asks only for what is new", async () => {
  live.wake();
  await hello(1);
  newest().says({ type: "changed", id: "c", version: 3 });
  newest().says({ type: "changed", id: "a", version: 4, removed: true });
  expect(news).toEqual([["c", 3], ["a", 4]]);
  notes = { b: 2, c: 3, d: 5 };
  newest().ends();
  await pass(1000);
  await hello(2);
  expect(asked).toEqual([0, 4]);
  expect(Object.fromEntries(live.versions)).toEqual(notes);
});

test("after an emergency restore the page asks for everything", async () => {
  notes = { a: 1, b: 7 };
  live.wake();
  await hello(1);
  // The server lost a change of `b`, and `c` is new since then.
  notes = { a: 1, b: 2, c: 9 };
  newest().ends();
  await pass(1000);
  await hello(2);
  expect(asked).toEqual([0, 7, 0]);
  expect(Object.fromEntries(live.versions)).toEqual(notes);
});

test("a change during the catch-up is not lost", async () => {
  let open = () => {};
  hold = new Promise((done) => (open = done));
  live.wake();
  newest().says({ type: "hello" });
  newest().says({ type: "changed", id: "c", version: 3 });
  expect(news).toEqual([]);
  open();
  await isCaughtUp(1);
  expect(live.versions.get("c")).toBe(3);
});

test("a connection that does not answer ends, and nothing asks the server again and again", async () => {
  live.wake();
  await pass(10_000);
  expect(newest().closed).toBe(true);
  await pass(1000);
  expect(sockets).toHaveLength(2);
  await hello(1);
  for (let i = 0; i < 5; i++) {
    newest().says(PONG);
    await pass(MINUTE);
  }
  expect([sockets.length, newest().sent.every((one) => one === PING), newest().sent.length, asked]).toEqual([2, true, 6, [0]]);
  await pass(10_000);
  expect(newest().closed).toBe(true);
});

test("a page that is hidden for a minute, or without a connection, does not try", async () => {
  live.wake();
  await hello(1);
  newest().says(PONG);
  live.hide();
  await pass(50_000);
  expect(newest().closed).toBe(false);
  live.wake();
  newest().says(PONG);
  await pass(15_000);
  newest().says(PONG);
  expect(newest().closed).toBe(false);
  live.hide();
  await pass(MINUTE);
  expect(newest().closed).toBe(true);
  await pass(60 * MINUTE);
  expect(sockets).toHaveLength(1);
  live.wake();
  expect(sockets).toHaveLength(2);
  live.stop();
  await pass(60 * MINUTE);
  expect(sockets).toHaveLength(2);
});

test("an ended login is told once, and the page tries again only when the user comes back", async () => {
  live.wake();
  await hello(1);
  newest().ends(LOGIN_ENDED);
  await pass(60 * MINUTE);
  expect([ended, sockets.length]).toEqual([1, 1]);
  live.wake();
  expect(sockets).toHaveLength(2);
});
