import { reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Found, MAX_WORDS, type Written } from "../src/shared/api";
import { CHANGES, migrate } from "../src/worker/schema";
import { DEVICE } from "./access";
import { ask, WHO } from "./ask";

const DAY = 24 * 60 * 60_000;
const notebook = () => env.NOTEBOOK.getByName("notebook");
const later = (time: number) => vi.setSystemTime(Date.now() + time);

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2035, 0, 5, 9, 30) }));
afterEach(async () => {
  vi.useRealTimers();
  await reset();
});

let count = 0;
const newId = () => `save-${String(++count).padStart(12, "0")}`;
async function create(text: string): Promise<Written> {
  later(1000);
  return (await notebook().create(WHO, newId(), text)) as Written;
}
const save = async ({ id, version }: Written, text: string) => (await notebook().save(WHO, id, newId(), version, text)) as Written;
const search = async (words: string) => (await notebook().search(WHO, words)) as Found;
const titles = async (words: string) => (await search(words)).notes.map(({ title }) => title);
const snippet = async (words: string) => (await search(words)).notes[0]?.preview;

test("the API finds a Bangla and an English word", async () => {
  await create("# Books\nকিতাব and a novel");
  const post = (body: unknown) => ask("/api/search", { as: DEVICE, method: "POST", body: JSON.stringify(body) });
  for (const words of ["কিতাব", "novel"]) {
    const answer = await post({ words });
    expect(await answer.json()).toMatchObject({ notes: [{ title: "Books", preview: "কিতাব and a novel" }], more: false });
  }
  for (const words of [undefined, 5, "x".repeat(MAX_WORDS + 1), "\uD800"]) expect((await post({ words })).status).toBe(400);
  expect((await post({ words: "x".repeat(MAX_WORDS) })).status).toBe(200);
  expect((await ask("/api/search?words=novel", { as: DEVICE })).status).toBe(405);
});

test("a vowel sign belongs to its letter, and a word finds what begins with it", async () => {
  await create("কিতাব");
  await create("কাজ");
  await create("বাজারের তালিকা");
  await create("notebook");
  expect(await titles("কা")).toEqual(["কাজ"]);
  expect(await titles("তাব")).toEqual([]);
  expect(await titles("কি")).toEqual(["কিতাব"]);
  // Bangla puts its endings at the word, so this holds for every word and not only for the last one.
  expect(await titles("বাজার তালিকা")).toEqual(["বাজারের তালিকা"]);
  expect(await titles("note")).toEqual(["notebook"]);
  expect(await titles("book")).toEqual([]);
});

test.each([
  ["ড়, as one character and as two", "\u09AC\u09BE\u09DC\u09BF", "\u09AC\u09BE\u09A1\u09BC\u09BF"],
  ["ঢ়", "\u0986\u09B7\u09BE\u09DD", "\u0986\u09B7\u09BE\u09A2\u09BC"],
  ["য়", "\u09B8\u09AE\u09DF", "\u09B8\u09AE\u09AF\u09BC"],
  ["ো, as one character and as two", "\u09AD\u09CB\u09B0", "\u09AD\u09C7\u09BE\u09B0"],
  ["a zero width joiner", "\u09B0\u200D\u09CD\u09AF\u09BE\u09AC", "\u09B0\u09CD\u09AF\u09BE\u09AC"],
  ["a zero width non-joiner", "\u0989\u09A6\u09CD\u200C\u09AC\u09C7\u0997", "\u0989\u09A6\u09CD\u09AC\u09C7\u0997"],
  ["é, as one character and as two", "caf\u00E9", "cafe\u0301"],
  ["accents", "Café Müller", "cafe muller"],
  ["capitals", "ÄRGER Notes", "ärger NOTES"],
])("both forms of a word find each other: %s", async (_, one, two) => {
  const { id } = await create(one);
  const other = await create(two);
  for (const words of [one, two]) expect((await search(words)).notes).toHaveLength(2);
  // The notes themselves are not changed.
  expect([await notebook().read(id), await notebook().read(other.id)]).toMatchObject([{ text: one }, { text: two }]);
});

test("the signs of Bangla are not accents, and a hasanta keeps its word together", async () => {
  await create("বড");
  await create("বড়");
  await create("ক্ষমা");
  await create("চাদ");
  await create("চাঁদ");
  expect((await titles("বড়")).map((title) => title.normalize("NFC"))).toEqual(["বড়".normalize("NFC")]);
  expect(await titles("ক্ষ")).toEqual(["ক্ষমা"]);
  expect(await titles("ষমা")).toEqual([]);
  expect(await titles("চাদ")).toEqual(["চাদ"]);
  expect(await titles("চাঁদ")).toEqual(["চাঁদ"]);
});

test("no sign in the search is a command", async () => {
  await create("alpha beta");
  await create("near text or not");
  await create("don't stop");
  for (const words of ['"', '""', "*", "-", "()", "^", ":", " ", "", "🙂", "\u0000", "'; --", "{}"]) expect([words, await titles(words)]).toEqual([words, []]);
  for (const words of ['alpha"', '"alpha" beta', "alpha* - beta", "(alpha) & beta", "text:alpha", "NEAR(alpha beta)", "alpha NOT beta", "alpha OR zebra", "^beta", "al\u0000pha"])
    expect(Array.isArray(await titles(words))).toBe(true);
  expect(await titles('"alpha" - beta*')).toEqual(["alpha beta"]);
  // As words, and not as operators
  expect(await titles("alpha NOT beta")).toEqual([]);
  expect(await titles("alpha OR zebra")).toEqual([]);
  expect(await titles("text:alpha")).toEqual([]);
  expect(await titles("text OR")).toEqual(["near text or not"]);
  expect(await titles("don't")).toEqual(["don't stop"]);
  expect(await titles("a ".repeat(MAX_WORDS / 2))).toEqual(["alpha beta"]);
});

test("the answer has the line with the word, without marks, and short", async () => {
  await create(`# Plan\nfirst line\n- [ ] buy **fresh** bread\n${"filler ".repeat(50)}needle ${"after ".repeat(50)}\nপ্রথম 😀 খবর`);
  expect(await snippet("fresh")).toBe("buy fresh bread");
  expect(await snippet("খবর")).toBe("প্রথম 😀 খবর");
  const long = (await snippet("needle"))!;
  expect(long).toMatch(/^…filler .*needle after .*after…$/);
  expect(long.length).toBeLessThan(165);
  // Only the title has the word, so the start of the text stands there as in the list.
  expect(await snippet("plan")).toMatch(/^first line buy fresh bread/);
  await create(`${"x".repeat(10_000)} faraway`);
  expect(await snippet("faraway")).toContain("faraway");
});

test("the newest notes come first, and there are at most 50", async () => {
  const first = await create("word 0");
  for (let i = 1; i < 50; i++) await create(`word ${i}`);
  expect(await search("word")).toMatchObject({ more: false });
  await create("word 50");
  later(1000);
  await save(first, "word 0 again");
  const { notes, more } = await search("word");
  expect([notes.length, more, notes[0]!.title, notes[1]!.title, notes[49]!.title]).toEqual([50, true, "word 0 again", "word 50", "word 2"]);
});

/** The whole index, to see that it has the words of the notes and no others. */
const indexed = () =>
  runInDurableObject(notebook(), (_, { storage: { sql } }) => {
    sql.exec("CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5vocab (search, row)");
    return sql.exec<{ term: string }>("SELECT term FROM terms ORDER BY term").toArray().map(({ term }) => term);
  });

test("the index follows every kind of change", async () => {
  const note = await create("one");
  expect([await titles("one"), await titles("two")]).toEqual([["one"], []]);
  const two = await save(note, "two");
  expect([await titles("one"), await titles("two")]).toEqual([[], ["two"]]);
  // A conflict
  const copy = await save(note, "three");
  expect([copy.outcome, await titles("two"), await titles("three")]).toEqual(["conflict", ["two"], ["three"]]);
  // A delete, and a change of a deleted note
  await notebook().remove(WHO, note.id, newId(), two.version);
  expect(await titles("two")).toEqual([]);
  const back = (await notebook().restore(WHO, note.id, newId())) as Written;
  expect(await titles("two")).toEqual(["two"]);
  const gone = (await notebook().remove(WHO, note.id, newId(), back.version)) as Written;
  await save(gone, "four");
  expect([await titles("two"), await titles("four")]).toEqual([[], ["four"]]);
  // An old version
  const now = (await notebook().read(note.id)) as unknown as Written;
  await notebook().restoreVersion(WHO, note.id, note.version, newId(), now.version);
  expect([await titles("four"), await titles("one")]).toEqual([[], ["one"]]);
});

/** The stored bytes of the index. A word can stay in them after no search finds it any more. */
const stored = () =>
  runInDurableObject(notebook(), (_, { storage }) =>
    storage.sql.exec<{ block: ArrayBuffer }>("SELECT block FROM search_data").toArray().map(({ block }) => new TextDecoder().decode(block)).join(),
  );

test("after 30 days nothing of a deleted note stays in the index, and its ID can come back", async () => {
  await create("stays");
  const note = await create("private words");
  await search("private");
  await notebook().remove(WHO, note.id, newId(), note.version);
  expect(await indexed()).toContain("private");
  expect(await stored()).toContain("private");
  later(30 * DAY);
  await runDurableObjectAlarm(notebook());
  expect(await indexed()).toEqual(["stays"]);
  expect(await stored()).not.toContain("private");
  expect(await runInDurableObject(notebook(), (_, { storage }) => storage.sql.exec("SELECT count(*) AS n FROM searched").one().n)).toBe(1);
  await create("another");
  await save(note, "back again");
  expect([await titles("private"), await titles("back"), await titles("another"), await titles("stays")]).toEqual([[], ["back again"], ["another"], ["stays"]]);
});

test("random changes and searches never get out of step", async () => {
  let seed = 7;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  const WORDS = ["apple", "pear", "কলা", "আম", "লিচু", "plum"];
  const words = () => Array.from({ length: 1 + random(3) }, () => WORDS[random(WORDS.length)]!).join(" ");
  const notes: Written[] = [];
  for (let step = 0; step < 400; step++) {
    later(1000);
    const note = notes[random(notes.length || 1)];
    const what = random(8);
    if (!note || what === 0) notes.push(await create(words()));
    else if (what < 4) await save(random(4) ? note : { ...note, version: 1 }, words());
    else if (what === 4) await notebook().remove(WHO, note.id, newId(), Date.now());
    else if (what === 5) await notebook().restore(WHO, note.id, newId());
    else if (what === 6 && !random(10)) {
      later(30 * DAY);
      await runDurableObjectAlarm(notebook());
    } else {
      const word = WORDS[random(WORDS.length)]!;
      const all = await runInDurableObject(notebook(), (_, { storage }) => storage.sql.exec<{ id: string; text: string }>("SELECT id, text FROM notes WHERE deleted_at IS NULL").toArray());
      const wanted = all.filter(({ text }) => text.split(" ").includes(word)).map(({ id }) => id);
      const { notes: found, more } = await search(word);
      if (more) expect(wanted.length).toBeGreaterThan(50);
      else expect(found.map(({ id }) => id).sort()).toEqual(wanted.sort());
    }
  }
});

test("notes from before the index are found", async () => {
  await runInDurableObject(env.NOTEBOOK.getByName("before"), (object, { storage }) => {
    storage.sql.exec("DROP TABLE search; DROP TABLE searched; DROP TABLE logins; DROP TABLE wrong_passwords; DELETE FROM schema_changes WHERE number > 1");
    storage.kv.delete("purge");
    // More than fit in one step, with the tables as the first schema made them
    for (let i = 0; i < 230; i++)
      storage.sql.exec("INSERT INTO notes VALUES (?, ?, ?, ?, '', 1, ?, NULL, NULL, ?)", `note-${i}`, i + 1, i + 1, `old ${i}`, i, `old ${i}`);
    expect(CHANGES.length).toBeGreaterThan(1);
    migrate(storage);
    expect((object.search(WHO, "old") as Found).notes[0]!.title).toBe("old 229");
    expect((object.search(WHO, "7") as Found).notes.map(({ title }) => title)).toContain("old 7");
    expect(storage.sql.exec("SELECT count(*) AS n FROM searched").one().n).toBe(230);
  });
});

/** What the index really holds, because `rowsWritten` does not count the inner tables of the index. */
function inside(sql: SqlStorage): Map<string, string> {
  const rows = new Map<string, string>();
  for (const [table, keys] of [["search_data", 1], ["search_idx", 2], ["search_docsize", 1]] as const)
    for (const row of sql.exec(`SELECT * FROM ${table}`).raw()) {
      const [key, value] = [row.slice(0, keys), row.slice(keys)].map((part) => part.map((one) => (one instanceof ArrayBuffer ? new Uint8Array(one).join() : one)).join("|"));
      rows.set(`${table} ${key}`, value!);
    }
  return rows;
}

// The numbers of web/README.md. Nearly all words of these texts differ, so real notes need fewer rows.
test.each([
  ["500 bytes", 500, 10],
  ["100 KB", 100_000, 90],
  ["1 MB", 999_000, 420],
])("a save writes nothing into the index, and the next search few rows: a note of %s", async (_, size, limit) => {
  await runInDurableObject(notebook(), async (object, { storage }) => {
    const { sql } = storage;
    const rows = async (work: () => unknown) => {
      const exec = vi.spyOn(sql, "exec");
      await work();
      const sum = exec.mock.results.reduce((sum, { value }) => sum + (value as SqlStorageCursor<never>).rowsWritten, 0);
      exec.mockRestore();
      return sum;
    };
    let seed = 1;
    const text = Array.from({ length: size / 10 }, () => `w${String((seed = (seed * 48271) % 2147483647) % 20_000).padStart(8, "0")}`).join(" ");
    for (let i = 0; i < 100; i++) await object.create(WHO, newId(), text.slice(i * 100, i * 100 + 500));
    let note = (await object.create(WHO, newId(), text)) as Written;
    object.search(WHO, "start");
    let sum = 0;
    const saves = 16;
    for (let i = 0; i < saves; i++) {
      const before = inside(sql);
      const written = await rows(async () => (note = (await object.save(WHO, note.id, newId(), note.version, `${text} ${i}`)) as Written));
      expect(written).toBe(i ? 2 : 3);
      expect(inside(sql)).toEqual(before);
      expect(await rows(() => object.search(WHO, "start"))).toBe(2);
      const after = inside(sql);
      sum += [...after].filter(([key, value]) => before.get(key) !== value).length + [...before.keys()].filter((key) => !after.has(key)).length;
      expect(await rows(() => object.search(WHO, "start"))).toBe(0);
    }
    expect(sum / saves).toBeGreaterThan(4);
    expect(sum / saves).toBeLessThan(limit);
  });
});
