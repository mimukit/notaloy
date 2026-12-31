import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MAX_NOTE, type Note, type Written } from "../src/shared/api";
import type { Draft } from "../src/page/outbox";
import { Browser, type Tab, type Weather } from "./browser";

let browser: Browser;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2035, 0, 5) });
  browser = new Browser();
});
afterEach(() => {
  vi.useRealTimers();
  expect(browser.problems).toEqual([]);
});

const pass = (time: number) => vi.advanceTimersByTimeAsync(time);
/** On a busy machine the stories take some seconds. */
const LONG = 60_000;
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

test.each(["in time", "in a hidden page", "after the limit of the lock"])("a late read changes nothing after a save %s", async (how) => {
  const { draft, tab, id } = await openNote();
  if (how === "after the limit of the lock") browser.freeze(`note:${id}`);
  browser.readTime = () => 20_000;
  const reading = tab.outbox.follow(id);
  await pass(6000);
  draft.edit("mine");
  if (how === "in a hidden page") tab.outbox.hide();
  await pass(10_000);
  const { base } = draft;
  expect([draft.state, texts()]).toEqual(["saved", ["mine"]]);
  await Promise.all([reading, pass(60_000)]);
  expect([draft.text, draft.base, draft.state]).toEqual(["mine", base, "saved"]);
  draft.edit("mine, longer");
  await pass(10_000);
  expect([texts(), browser.server.conflicts]).toEqual([["mine, longer"], 0]);
});

test("a note that opens during a save opens with the saved text", async () => {
  const { draft, id } = await openNote();
  const second = browser.tab();
  browser.readTime = () => 5000;
  const reading = second.outbox.read(id);
  await pass(100);
  draft.edit("newer");
  const [found] = await Promise.all([reading, pass(20_000)]);
  expect(found).toMatchObject({ text: "newer", version: draft.base });
});

test("after an emergency restore a read ends, and gives the older note", async () => {
  const { draft, tab, id } = await openNote();
  const { version } = browser.server.notes.get(id)!;
  draft.edit("newer");
  await pass(2200);
  Object.assign(browser.server.notes.get(id)!, { version, text: "start" });
  const [found] = await Promise.all([tab.outbox.read(id), pass(1000)]);
  expect(found).toMatchObject({ text: "start", version });
  // The open page does not go back. Its next change becomes a copy, so both texts stay.
  await Promise.all([tab.outbox.follow(id), pass(1000)]);
  draft.edit("newest");
  await pass(3000);
  expect(texts()).toEqual(["start", "newest"]);
});

test("a saved text that an emergency restore took away goes out again by itself, once for all tabs", async () => {
  const { tab, id, draft } = await openNote("words");
  const second = browser.tab();
  const other = second.outbox.open({ id, version: draft.base, text: "words" });
  browser.server.notes.delete(id);
  await Promise.all([tab.outbox.follow(id), second.outbox.follow(id), pass(3000)]);
  expect([texts(), draft.state, other.state]).toEqual([["words"], "saved", "saved"]);
  expect([draft.id, other.id]).toEqual([...browser.server.notes.keys(), ...browser.server.notes.keys()]);
  expect(draft.id).not.toBe(id);
});

test("after an emergency restore to an older text the page keeps its own as a copy", async () => {
  const { tab, id, draft } = await openNote();
  const { version } = browser.server.notes.get(id)!;
  draft.edit("newer");
  await pass(2200);
  Object.assign(browser.server.notes.get(id)!, { version, text: "start" });
  await Promise.all([tab.outbox.follow(id), pass(1000)]);
  expect([texts(), draft.text, draft.state, draft.conflictOf]).toEqual([["start", "newer"], "newer", "saved", id]);
});

test("a deleted note does not come back without a change of its text", async () => {
  const { tab, id, draft } = await openNote();
  const { version } = browser.server.notes.get(id)!;
  const read = vi.spyOn(browser.server, "read");
  read.mockReturnValue({ ...browser.server.read(id), version: version + 1, deletedAt: 1 } as Note);
  await Promise.all([tab.outbox.follow(id), pass(1000)]);
  expect(draft.deleted).toBe("deleted");
  read.mockReturnValue({ error: "gone" });
  await Promise.all([tab.outbox.follow(id), pass(1000)]);
  expect([draft.deleted, draft.text, browser.server.arrived]).toEqual(["gone", "start", []]);
});

test("the news of its own save makes a tab read nothing, and the news of another device does", async () => {
  const { tab, id, draft } = await openNote();
  const read = vi.spyOn(browser.server, "read");
  draft.edit("mine");
  await pass(2045);
  // The news comes before the answer.
  const { version } = browser.server.notes.get(id)!;
  expect(draft.base).toBeLessThan(version);
  await Promise.all([tab.outbox.news(id, version), pass(1000)]);
  expect([draft.base, read.mock.calls.length]).toEqual([version, 0]);
  const theirs = browser.server.write({ save: "other", id, base: version, text: "theirs" }) as Written;
  await Promise.all([tab.outbox.news(id, theirs.version), pass(1000)]);
  expect([draft.text, read.mock.calls.length]).toEqual(["theirs", 1]);
});

test("a newer text that comes during typing shows after the save, and an older one never", async () => {
  const { draft, id, tab } = await openNote();
  draft.edit("mine");
  await pass(2045);
  // The save is done on the server, and its answer is on the way.
  const { version } = browser.server.notes.get(id)!;
  browser.server.write({ save: "other", id, base: version, text: "theirs" });
  tab.outbox.heard(id, { version: version + 1, text: "theirs" });
  tab.outbox.heard(id, { version, text: "mine" });
  expect([draft.text, draft.unsent]).toEqual(["mine", true]);
  await pass(100);
  expect([draft.text, draft.base, draft.unsent]).toEqual(["theirs", version + 1, false]);
  // It also shows when the user takes a change back.
  draft.edit("theirs!");
  tab.outbox.heard(id, { version: version + 2, text: "again" });
  draft.edit("theirs");
  expect(draft.text).toBe("theirs");
  await pass(2100);
  expect([draft.text, browser.server.arrived.length]).toEqual(["again", 2]);
});

test("a newer text waits for the end of a composition", async () => {
  const { draft, id, tab } = await openNote();
  let composing = true;
  draft.busy = () => composing;
  tab.outbox.heard(id, { version: 99, text: "theirs" });
  await pass(10_000);
  expect([draft.text, draft.base < 99]).toEqual(["start", true]);
  composing = false;
  await pass(2000);
  expect([draft.text, draft.base]).toEqual(["theirs", 99]);
});

test("many calls of `follow` ask once at a time, and once more at the end", async () => {
  const { draft, id, tab } = await openNote();
  const read = vi.spyOn(browser.server, "read");
  const calls = Array.from({ length: 50 }, () => tab.outbox.follow(id));
  await pass(40);
  browser.server.write({ save: "other", id, base: draft.base, text: "theirs" });
  calls.push(tab.outbox.follow(id));
  await Promise.all([...calls, pass(1000)]);
  expect([read.mock.calls.length, draft.text]).toEqual([2, "theirs"]);
  await Promise.all([tab.outbox.follow(id), pass(1000)]);
  expect(read).toHaveBeenCalledTimes(3);
});

test("a tab without unsent text goes on from the save of another tab", async () => {
  const { draft, id } = await openNote();
  const second = browser.tab();
  const other = second.outbox.open({ id, version: draft.base, text: "start" });
  draft.edit("one");
  await pass(2100);
  expect([other.text, other.base]).toEqual(["one", draft.base]);
  other.edit("one two");
  await pass(2100);
  expect([draft.text, texts(), browser.server.conflicts]).toEqual(["one two", ["one two"], 0]);
});

test("a text that another tab left goes into the open note of this tab", async () => {
  const { draft, tab, id } = await openNote();
  const second = browser.tab();
  const other = second.outbox.open({ id, version: draft.base, text: "start" });
  browser.weather = () => "offline";
  draft.edit("left behind");
  await pass(3000);
  browser.crash(tab);
  browser.weather = () => "good";
  await Promise.all([second.outbox.adopt(), pass(200)]);
  expect([other.text, texts(), browser.server.conflicts]).toEqual(["left behind", ["left behind"], 0]);
});

test.each([0, 5, 30, 200, 1000, 1900])("a reload %i ms after the last key makes no second note and no copy", async (wait) => {
  for (const known of [false, true]) {
    browser = new Browser();
    const { tab, draft, id } = known ? await openNote("a") : { ...(await openNote("a")), id: null };
    const typing = known ? draft : tab.outbox.open(null);
    await pass(100);
    for (const text of ["a", "ab", "abc"]) {
      typing.edit(text);
      await pass(1);
    }
    typing.edit("abcd");
    await pass(wait);
    tab.outbox.hide();
    // Without this, the request leaves and the store never hears of it. Only the last key itself needs more.
    if (!wait) await pass(0);
    browser.crash(tab);
    const next = browser.tab();
    await Promise.all([next.outbox.adopt(), pass(10_000)]);
    expect([texts(), browser.server.conflicts, browser.kept.size]).toEqual([id ? ["abcd"] : ["a", "abcd"], 0, 0]);
  }
});

test("a repeated request gets an old answer, so the page asks for newer texts", async () => {
  const { draft, id } = await openNote();
  browser.weather = () => "answer lost";
  draft.edit("mine");
  await pass(2100);
  browser.server.write({ save: "other", id, base: browser.server.notes.get(id)!.version, text: "theirs" });
  browser.weather = () => "good";
  await pass(10_000);
  expect([draft.text, draft.state, texts()]).toEqual(["theirs", "saved", ["theirs"]]);
});

test("a store that never answers stops neither the page nor a save, and is said", async () => {
  const { draft, tab } = await openNote();
  browser.storeHangs = true;
  browser.weather = () => "offline";
  let adopted: boolean | null = null;
  void tab.outbox.adopt().then((done) => (adopted = done));
  await pass(3100);
  expect(adopted).toBe(false);
  draft.edit("one");
  await pass(500);
  expect([draft.kept, tab.outbox.unsafe]).toEqual([false, true]);
  await pass(1000);
  expect([draft.kept, draft.broken]).toEqual([false, true]);
  browser.weather = () => "good";
  await pass(20_000);
  expect([texts(), draft.state]).toEqual([["one"], "saved"]);
});

test("a text counts as kept only when the store took it", async () => {
  const { draft } = await openNote();
  browser.weather = () => "offline";
  draft.edit("one");
  expect([draft.kept, draft.broken]).toEqual([false, false]);
  await pass(10);
  expect([draft.kept, draft.broken]).toEqual([true, false]);
  browser.storeWorks = false;
  draft.edit("two");
  await pass(10);
  expect([draft.kept, draft.broken]).toEqual([false, true]);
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

/**
 * Types, crashes, reloads, switches notes, reads late and loses requests, and then checks that the server has each last
 * text. All the time, a note that counts as saved must show the text that the server has for its version.
 */
async function story(seed: number, { tabs, others }: { tabs: number; others: boolean }) {
  browser = new Browser();
  const next = random(seed);
  const pick = <T>(list: T[]): T => list[Math.floor(next() * list.length)]!;
  const bad: Weather[] = ["offline", "answer lost", "signed-out", "failed"];
  let rough = 0;
  browser.weather = () => (next() < rough ? pick(bad) : "good");
  browser.readTime = () => pick([1, 40, 300, 3000, 15_000]);
  /** The last text of each draft, by its key, which stays the same in the next tab. */
  const expected = new Map<string, string>();
  const other = new Set<string>();
  let made = 0;
  let count = 0;

  /** The drafts that had unsent text at the same time as another draft of their note. Only they may become a copy. */
  const crossed = new Set<string>();
  browser.onCopy = (key) => !others && !crossed.has(key) && browser.problems.push(`${seed}: a copy of a text that crossed no other`);
  const type = (tab: Tab, draft: Draft) => {
    if (draft.id === null && draft.text === "") made++;
    // The answer to a repeated request is old. Until the tab has asked again, it can miss the text of the other tab.
    if (!draft.unsent && !tab.reading.has(draft.id!)) crossed.delete(draft.key);
    draft.edit(`text ${++count} of ${seed}`);
    expected.set(draft.key, draft.text);
    // What a closed tab left is unsent too.
    const unsent = [...browser.tabs.flatMap((tab) => tab.outbox.unsent()), ...browser.kept.values()];
    const keys = new Set(unsent.filter(({ id }) => id !== null && id === draft.id).map(({ key }) => key));
    if (keys.size > 1) for (const key of keys) crossed.add(key);
  };

  /** The newest version that each draft had */
  const seen = new Map<string, number>();
  const check = () => {
    for (const { outbox } of browser.tabs)
      for (const { key, id, base, text, unsent } of outbox.drafts.values()) {
        if (unsent || !id) continue;
        if (browser.server.texts.get(`${id} ${base}`) !== text) browser.problems.push(`${seed}: a wrong text counts as saved`);
        if (base < (seen.get(key + id) ?? 0)) browser.problems.push(`${seed}: an older text came back`);
        seen.set(key + id, base);
      }
  };

  const shown = (tab: Tab) => [...tab.outbox.drafts.values()].find((one) => one.open);
  const turns = new Map<Tab, number>();
  const enter = async (tab = pick(browser.tabs)) => {
    const turn = (turns.get(tab) ?? 0) + 1;
    turns.set(tab, turn);
    // A note whose first answer was lost is in the list of the server too. Who opens it there gets a second draft.
    const ids = [...(others ? browser.server.notes.keys() : browser.known)];
    const id = !ids.length || next() < 0.3 ? null : pick(ids);
    if (id && shown(tab)?.id === id) return;
    const found = id && !tab.outbox.find(id) ? await tab.outbox.read(id) : null;
    if (turns.get(tab) !== turn || (found && "error" in found)) return;
    shown(tab)?.close();
    const waiting = id && tab.outbox.find(id);
    if (waiting) waiting.open = true;
    else if (!id || found) tab.outbox.open(found);
  };
  /** The user comes back to the page. */
  const wake = (tab: Tab) => {
    tab.outbox.wake();
    void tab.outbox.adopt();
    const id = shown(tab)?.id;
    if (id) void tab.outbox.follow(id);
  };
  const start = async () => {
    const tab = browser.tab();
    // As the page does, before it opens a note
    await Promise.all([tab.outbox.adopt(), pass(20)]);
    void enter(tab);
  };
  for (let i = 0; i < tabs; i++) await start();

  for (let step = 0; step < 80; step++) {
    const tab = pick(browser.tabs);
    const draft = shown(tab);
    const what = next();
    if (what < 0.55 && draft) type(tab, draft);
    else if (what < 0.65) void enter(tab);
    else if (what < 0.71) rough = pick([0, 0.5, 1]);
    else if (what < 0.75) wake(tab);
    else if (what < 0.79) tab.outbox.hide();
    else if (what < 0.83 && draft?.id) void tab.outbox.follow(draft.id);
    else if (what < 0.87) {
      // The last keys right before a reload go out while the browser still keeps them.
      if (draft) type(tab, draft);
      const wait = pick([0, 1, 10, 200, 1990, 2010, 2050]);
      await pass(wait);
      tab.outbox.hide();
      // The page can end between the request and what the store should know about it.
      if (wait < 10 || next() < 0.5) await pass(pick([0, 0, 1, 30, 60]));
      browser.crash(tab);
      await start();
    } else if (what < 0.93) {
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
    check();
    await pass(pick([1, 5, 50, 90, 500, 2500, 12_000]));
    check();
  }

  // With a good connection, every tab ends with the newest text.
  rough = 0;
  for (const tab of browser.tabs) wake(tab);
  await pass(10 * 60_000);
  if (others) for (const tab of browser.tabs) wake(tab);
  await pass(60_000);
  check();
  for (const { id, base, state } of browser.tabs.flatMap((tab) => shown(tab) ?? []))
    if (id) expect([seed, state, base]).toEqual([seed, "saved", browser.server.notes.get(id)!.version]);

  for (const tab of browser.tabs) browser.crash(tab);
  const last = browser.tab();
  void last.outbox.adopt();
  await pass(10 * 60_000);
  const lost = [...expected.values(), ...other].filter((text) => !browser.server.has(text));
  expect({ seed, lost, kept: browser.kept.size, drafts: last.outbox.drafts.size }).toEqual({ seed, lost: [], kept: 0, drafts: 0 });
  expect(browser.problems).toEqual([]);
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
}, LONG);

test("two tabs alone make a copy only when both had unsent text", async () => {
  let conflicts = 0;
  for (let seed = 1; seed <= 100; seed++) {
    await story(seed, { tabs: 2, others: false });
    conflicts += browser.server.conflicts;
  }
  expect(conflicts).toBeGreaterThan(5);
}, LONG);

test("one tab alone never makes a copy or a second note", async () => {
  for (let seed = 1; seed <= 50; seed++) {
    const { made } = await story(seed, { tabs: 1, others: false });
    expect([seed, browser.server.conflicts]).toEqual([seed, 0]);
    expect(browser.server.notes.size).toBeLessThanOrEqual(made);
  }
}, LONG);

test("a hidden page waits while another tab sends the same note", async () => {
  const { draft, tab, id } = await openNote();
  const second = browser.tab();
  const found = await Promise.all([second.outbox.read(id), pass(100)]).then(([note]) => note);
  if ("error" in found) throw new Error(found.error);
  const theirs = second.outbox.open(found);
  draft.edit("first tab");
  theirs.edit("second tab");
  await pass(20);
  void theirs.send();
  await pass(20);
  tab.outbox.hide();
  await pass(3000);
  expect(texts().sort()).toEqual(["first tab", "second tab"]);
  expect(browser.problems).toEqual([]);
});

test("news about a new note that comes before the answer to its first save is not lost", async () => {
  const tab = browser.tab();
  const draft = tab.outbox.open(null);
  draft.edit("mine");
  while (!browser.server.notes.size) await pass(5);
  const [id, { version }] = [...browser.server.notes][0]!;
  const theirs = browser.server.write({ save: "other", id, base: version, text: "theirs" }) as Written;
  await tab.outbox.news(id, theirs.version);
  expect(draft.id).toBeNull();
  await pass(3000);
  expect([draft.id, draft.text, draft.base, draft.state]).toEqual([id, "theirs", theirs.version, "saved"]);
});
