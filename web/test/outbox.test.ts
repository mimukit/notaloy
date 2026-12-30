import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MAX_NOTE } from "../src/shared/api";
import { Browser, type Weather } from "./browser";

let browser: Browser;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2035, 0, 5) });
  browser = new Browser();
});
afterEach(() => void vi.useRealTimers());

const pass = (time: number) => vi.advanceTimersByTimeAsync(time);
const texts = () => [...browser.server.notes.values()].map((note) => note.text);
const sent = () => browser.server.arrived.map((write) => write.text);

/** A note that is on the server and open in a tab. */
async function openNote(text = "start") {
  const answer = browser.server.write({ save: `first-${text}`, id: null, base: 0, text });
  if ("error" in answer) throw new Error();
  browser.server.arrived.length = 0;
  const tab = browser.tab();
  return { tab, id: answer.id, draft: tab.outbox.open({ id: answer.id, version: answer.version, text }) };
}

test("a text goes out 2 seconds after the last key, and nothing stays in the browser", async () => {
  const { draft } = await openNote();
  draft.edit("one");
  expect(draft.state).toBe("sending");
  await pass(1900);
  draft.edit("one two");
  await pass(1900);
  expect([sent(), [...browser.kept.values()].map((kept) => kept.text)]).toEqual([[], ["one two"]]);
  await pass(300);
  expect([sent(), draft.state, browser.kept.size]).toEqual([["one two"], "saved", 0]);
  await pass(60 * 60_000);
  expect(browser.server.arrived).toHaveLength(1);
});

test("steady typing is saved at least every 10 seconds, one request at a time", async () => {
  const { draft } = await openNote();
  for (let i = 1; i <= 25; i++) {
    draft.edit("x".repeat(i));
    await pass(1000);
  }
  expect(sent().map((text) => text.length)).toEqual([10, 20]);
  await pass(3000);
  expect([texts(), browser.server.conflicts]).toEqual([["x".repeat(25)], 0]);
});

test("after a lost answer the same request goes first, then the newer text on top of it", async () => {
  const { draft } = await openNote();
  browser.weather = () => "answer lost";
  draft.edit("one");
  await pass(2200);
  expect(draft.state).toBe("offline");
  draft.edit("one two");
  browser.weather = () => "good";
  await pass(10_000);
  const [first, again, newer] = browser.server.arrived;
  expect(again).toEqual(first);
  expect(newer).toMatchObject({ text: "one two", base: expect.any(Number) });
  expect(newer!.save).not.toBe(first!.save);
  expect([texts(), browser.server.conflicts, draft.state]).toEqual([["one two"], 0, "saved"]);
});

test("a new note is made once, also when the answer is lost and the page closes", async () => {
  const tab = browser.tab();
  const draft = tab.outbox.open(null);
  await pass(5000);
  expect([browser.server.arrived.length, draft.unsent]).toEqual([0, false]);
  browser.weather = () => "answer lost";
  draft.edit("new");
  await pass(2100);
  draft.edit("new and more");
  await pass(10);
  browser.crash(tab);
  browser.weather = () => "good";
  const next = browser.tab();
  await Promise.all([next.outbox.adopt(), pass(1000)]);
  expect([texts(), browser.kept.size, next.outbox.drafts.size]).toEqual([["new and more"], 0, 0]);
});

test("the pause between two tries grows, and `wake` ends it", async () => {
  const { draft, tab } = await openNote();
  const tries: number[] = [];
  const start = Date.now();
  browser.weather = () => (tries.push(Math.round((Date.now() - start) / 1000)), "offline");
  draft.edit("one");
  await pass(40 * 60_000);
  expect(tries.slice(0, 9)).toEqual([2, 4, 8, 16, 32, 64, 129, 257, 513]);
  // At most 5 minutes
  expect(tries.slice(9)).toEqual([813, 1113, 1413, 1713, 2013, 2313]);
  browser.weather = () => "good";
  tab.outbox.wake();
  await pass(100);
  expect([draft.state, texts()]).toEqual(["saved", ["one"]]);
});

test("a hidden page sends at once and does not wait for the store", async () => {
  const { draft, tab } = await openNote();
  await pass(10);
  draft.edit("last words");
  tab.outbox.hide();
  browser.crash(tab);
  await pass(50);
  expect(texts()).toEqual(["last words"]);
});

test("the user goes on in the copy after a conflict", async () => {
  const { draft, id } = await openNote();
  const other = browser.server.write({ save: "other", id, base: draft.base, text: "from the phone" });
  expect(other).toMatchObject({ outcome: "saved" });
  draft.edit("mine");
  await pass(2100);
  expect([draft.conflictOf, draft.id !== id]).toEqual([id, true]);
  draft.edit("mine, longer");
  await pass(3000);
  expect([texts(), browser.server.conflicts]).toEqual([["from the phone", "mine, longer"], 1]);
});

test("two tabs with one note keep both texts, and no tab takes the text of a live one", async () => {
  const { draft, tab, id } = await openNote();
  const second = browser.tab();
  const other = second.outbox.open({ id, version: draft.base, text: "start" });
  browser.weather = () => "offline";
  draft.edit("from tab one");
  other.edit("from tab two");
  await pass(3000);
  expect(browser.kept.size).toBe(2);
  await Promise.all([second.outbox.adopt(), pass(100)]);
  expect(second.outbox.drafts.size).toBe(1);
  // The first tab crashes, and the second one brings both texts to the server.
  browser.crash(tab);
  browser.weather = () => "good";
  await Promise.all([second.outbox.adopt(), pass(100)]);
  await pass(10_000);
  expect([texts().sort(), browser.kept.size]).toEqual([["from tab one", "from tab two"], 0]);
});

test("a note that is gone becomes a new one", async () => {
  const { draft, id } = await openNote();
  browser.server.notes.delete(id);
  draft.edit("still here");
  await pass(2500);
  expect([texts(), draft.state, draft.id !== id]).toEqual([["still here"], "saved", true]);
});

test("a used save ID gets one new try and then stops", async () => {
  const { draft } = await openNote();
  const write = vi.spyOn(browser.server, "write").mockReturnValue({ error: "save-id-used" });
  draft.edit("one");
  await pass(60 * 60_000);
  expect(write).toHaveBeenCalledTimes(2);
  expect(write.mock.calls[0]![0].save).not.toBe(write.mock.calls[1]![0].save);
  expect([draft.state, [...browser.kept.values()][0]!.text]).toEqual(["refused", "one"]);
  // The next change is a new reason to try.
  write.mockRestore();
  draft.edit("one two");
  await pass(2200);
  expect(texts()).toEqual(["one two"]);
});

test.each([
  ["too-large", "ক".repeat(MAX_NOTE / 2)],
  ["not-unicode", "a\uD800"],
])("a text that is %s stays in the browser and goes nowhere", async (state, text) => {
  const { draft } = await openNote();
  draft.edit(text);
  await pass(60 * 60_000);
  expect([draft.state, browser.server.arrived.length, [...browser.kept.values()][0]!.text === text]).toEqual([state, 0, true]);
  draft.edit("short");
  await pass(2200);
  expect([draft.state, texts(), browser.kept.size]).toEqual(["saved", ["short"], 0]);
});

test("a store that fails stops no save and is said", async () => {
  const { draft, tab } = await openNote();
  browser.storeWorks = false;
  browser.weather = () => "offline";
  draft.edit("one");
  await pass(10);
  expect([draft.broken, tab.outbox.unsafe]).toEqual([true, true]);
  browser.weather = () => "good";
  await pass(10_000);
  expect([texts(), draft.broken, tab.outbox.unsafe]).toEqual([["one"], false, false]);
});

test("a closed draft goes out, and the note can be opened again before that", async () => {
  const { draft, tab, id } = await openNote();
  browser.weather = () => "offline";
  draft.edit("one");
  draft.close();
  await pass(5000);
  expect(tab.outbox.find(id)).toBe(draft);
  browser.weather = () => "good";
  tab.outbox.wake();
  await pass(100);
  expect([texts(), tab.outbox.drafts.size, tab.outbox.find(id)]).toEqual([["one"], 0, undefined]);
});

test("a newer text of the server never replaces unsent text", async () => {
  const { draft } = await openNote();
  draft.edit("mine");
  expect(draft.follow({ version: 99, text: "theirs" })).toBe(false);
  await pass(2200);
  expect(draft.follow({ version: 99, text: "theirs" })).toBe(true);
  expect([draft.text, draft.base, draft.unsent]).toEqual(["theirs", 99, false]);
});

/** Numbers that look random and are the same in each run. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Types, crashes, reloads, switches notes and loses requests, and then checks that the server has each last text. */
async function story(seed: number, { tabs, others }: { tabs: number; others: boolean }) {
  browser = new Browser();
  const next = random(seed);
  const pick = <T>(list: T[]): T => list[Math.floor(next() * list.length)]!;
  const bad: Weather[] = ["offline", "answer lost", "signed-out", "failed"];
  let rough = 0;
  browser.weather = () => (next() < rough ? pick(bad) : "good");
  /** The last text of each draft, by its key, which stays the same in the next tab. */
  const expected = new Map<string, string>();
  const other = new Set<string>();
  let made = 0;
  let count = 0;

  const enter = (tab = pick(browser.tabs)) => {
    for (const draft of tab.outbox.drafts.values()) if (draft.open) draft.close();
    // A note whose first answer was lost is in the list of the server too. Who opens it there gets a second draft.
    const ids = [...(others ? browser.server.notes.keys() : browser.known)];
    if (!ids.length || next() < 0.3) return void tab.outbox.open(null);
    const id = pick(ids);
    const waiting = tab.outbox.find(id);
    if (waiting) waiting.open = true;
    else tab.outbox.open({ id, ...browser.server.notes.get(id)! });
  };
  const start = async () => {
    const tab = browser.tab();
    // As the page does, before it opens a note
    await Promise.all([tab.outbox.adopt(), pass(20)]);
    enter(tab);
  };
  for (let i = 0; i < tabs; i++) await start();

  for (let step = 0; step < 80; step++) {
    const tab = pick(browser.tabs);
    const draft = [...tab.outbox.drafts.values()].find((one) => one.open);
    const what = next();
    if (what < 0.6 && draft) {
      if (draft.id === null && draft.text === "") made++;
      draft.edit(`text ${++count} of ${seed}`);
      expected.set(draft.key, draft.text);
    } else if (what < 0.7) enter(tab);
    else if (what < 0.76) rough = pick([0, 0.5, 1]);
    else if (what < 0.8) tab.outbox.wake();
    else if (what < 0.84) tab.outbox.hide();
    else if (what < 0.88) void tab.outbox.adopt();
    else if (what < 0.93) {
      // A crash can take only the last few milliseconds.
      await pass(20);
      browser.crash(tab);
      await start();
    } else if (others && browser.server.notes.size) {
      const [id, note] = pick([...browser.server.notes]);
      const text = `other ${++count} of ${seed}`;
      browser.server.write({ save: text, id, base: note.version, text });
      other.add(text);
    }
    await pass(pick([1, 5, 50, 90, 500, 2500, 12_000]));
  }

  await pass(20);
  for (const tab of browser.tabs) browser.crash(tab);
  rough = 0;
  const last = browser.tab();
  void last.outbox.adopt();
  await pass(10 * 60_000);
  const lost = [...expected.values(), ...other].filter((text) => !browser.server.has(text));
  expect({ seed, lost, kept: browser.kept.size, drafts: last.outbox.drafts.size }).toEqual({ seed, lost: [], kept: 0, drafts: 0 });
  return { made };
}

test("no text is lost in random stories with two tabs and another device", async () => {
  let conflicts = 0;
  for (let seed = 1; seed <= 50; seed++) {
    await story(seed, { tabs: 2, others: true });
    conflicts += browser.server.conflicts;
  }
  // The stories are not harmless.
  expect(conflicts).toBeGreaterThan(20);
});

test("one tab alone never makes a copy or a second note", async () => {
  for (let seed = 1; seed <= 50; seed++) {
    const { made } = await story(seed, { tabs: 1, others: false });
    expect([seed, browser.server.conflicts]).toEqual([seed, 0]);
    expect(browser.server.notes.size).toBeLessThanOrEqual(made);
  }
});
