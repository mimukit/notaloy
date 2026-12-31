import { evictDurableObject, reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Changes, checkOf, MAX_NOTE, type Note, type NoteList, type OldVersion, type Written } from "../src/shared/api";
import { DEVICE } from "./access";
import { ask, WHO } from "./ask";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const START = Date.UTC(2035, 0, 5, 9, 30);
const notebook = () => env.NOTEBOOK.getByName("notebook");
const later = (time: number) => vi.setSystemTime(Date.now() + time);

// Only the date is false. No test waits.
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: START }));
afterEach(async () => {
  vi.useRealTimers();
  await reset();
});

const send = (method: string, path: string, body?: unknown) =>
  ask(path, { as: DEVICE, method, body: body === undefined ? undefined : JSON.stringify(body) });

async function good<T>(answer: Promise<Response>): Promise<T> {
  const response = await answer;
  expect([response.status, response.headers.get("Content-Type")]).toEqual([200, "application/json"]);
  return response.json();
}
const get = <T>(path: string) => good<T>(send("GET", path));

async function refused(answer: Promise<Response>, status: number, error: string) {
  const response = await answer;
  expect([response.status, (await response.json<{ error: string }>()).error]).toEqual([status, error]);
}

let count = 0;
const newId = () => `save-${String(++count).padStart(12, "0")}`;
const create = (text: string, save = newId()) => good<Written>(send("POST", "/api/notes", { save, text }));
const put = (id: string, base: number, text: string, save = newId()) => good<Written>(send("PUT", `/api/notes/${id}`, { save, base, text }));
const act = (path: string, base?: number, save = newId()) => send("POST", `/api/notes/${path}`, { save, base });
const remove = (id: string, base: number, save?: string) => good<Written>(act(`${id}/delete`, base, save));
const restore = (id: string, save?: string) => good<Written>(act(`${id}/restore`, undefined, save));
const read = (id: string) => get<Note>(`/api/notes/${id}`);
const list = async () => (await get<NoteList>("/api/notes")).notes;
const deleted = async () => (await get<NoteList>("/api/deleted")).notes;
const versions = async (id: string) => (await get<{ versions: OldVersion[] }>(`/api/notes/${id}/versions`)).versions;
const changes = (since: number) => get<Changes>(`/api/changes/${since}`);
const oldTexts = async (id: string) =>
  Promise.all((await versions(id)).map(async ({ version }) => (await get<{ text: string }>(`/api/notes/${id}/versions/${version}`)).text));

/** Everything that is stored, to see that nothing changed. */
const everything = () =>
  runInDurableObject(notebook(), (_, { storage: { sql } }) =>
    ["notes", "note_versions", "removed_notes", "answers"].map((table) => sql.exec(`SELECT * FROM ${table}`).toArray()),
  );

test("a note is created, read, listed and saved", async () => {
  const first = await create("# Weekend\n\nA **bold** idea\n");
  expect(first).toEqual({ outcome: "saved", id: expect.stringMatching(/^[0-9a-f-]{36}$/), version: START });
  const summary = {
    id: first.id, version: START, title: "Weekend", preview: "A bold idea", createdAt: START, updatedAt: START, deletedAt: null, conflictOf: null,
  };
  expect(await get("/api/notes")).toEqual({ number: START, notes: [summary] });
  expect(await read(first.id)).toEqual({ ...summary, text: "# Weekend\n\nA **bold** idea\n" });
  later(MINUTE);
  const second = await put(first.id, first.version, "# Work");
  expect(second).toEqual({ outcome: "saved", id: first.id, version: START + MINUTE });
  expect(await read(first.id)).toMatchObject({ title: "Work", text: "# Work", version: second.version, createdAt: START, updatedAt: START + MINUTE });
});

test.each([
  ["", "New note", ""],
  ["- \n", "New note", ""],
  ["one\ntwo\n\n- [x] three\n> four", "one", "two three four"],
  ["intro\n# Title\nbody", "Title", "intro body"],
  ["```\n# code\n```\n## বাজারের তালিকা\r\nসবজি আর ফল\r\n", "বাজারের তালিকা", "# code সবজি আর ফল"],
])("%j has the right title and preview", async (text, title, preview) => {
  expect(await read((await create(text)).id)).toMatchObject({ title, preview });
});

test("a line that is hard for the Markdown rules does not stop a save", async () => {
  const text = "*a ".repeat(MAX_NOTE / 3);
  expect((await create(text)).outcome).toBe("saved");
});

test("text comes back exactly, and after a new start of the object too", async () => {
  const text = "\uFEFF---\ntags: [a]\n---\r\n\tজ্ঞ  \u0000 e\u0301 \u00e9 🙂\u2028\r\n\n";
  const { id } = await create(text);
  await evictDurableObject(notebook());
  expect((await read(id)).text).toBe(text);
});

test("two saves from the same version keep both texts", async () => {
  const { id, version } = await create("start");
  const [a, b] = await Promise.all([put(id, version, "from the Mac"), put(id, version, "from the phone")]);
  const [saved, copy] = a.outcome === "saved" ? [a, b] : [b, a];
  expect(saved).toMatchObject({ outcome: "saved", id });
  expect(copy).toMatchObject({ outcome: "conflict", conflictOf: id });
  expect(copy.id).not.toBe(id);
  const texts = [(await read(saved.id)).text, (await read(copy.id)).text].sort();
  expect(texts).toEqual(["from the Mac", "from the phone"]);
  expect((await read(copy.id)).conflictOf).toBe(id);
  expect(await list()).toHaveLength(2);
});

test("the user goes on typing in the conflict copy", async () => {
  const { id, version } = await create("start");
  await put(id, version, "newer");
  const copy = await put(id, version, "mine");
  expect(await put(copy.id, copy.version, "mine, longer")).toMatchObject({ outcome: "saved", id: copy.id });
  expect(await read(copy.id)).toMatchObject({ text: "mine, longer", conflictOf: id });
  expect((await read(id)).text).toBe("newer");
  expect(await list()).toHaveLength(2);
});

test("a conflict keeps the text of the note in its history", async () => {
  const { id, version } = await create("start");
  await put(id, version, "newer");
  await put(id, version, "mine");
  later(MINUTE);
  // Only a minute after the first version, but the conflict kept this one.
  await put(id, (await read(id)).version, "newest");
  expect(await oldTexts(id)).toEqual(["newer", "start"]);
});

test("a base that the note never had is a conflict", async () => {
  const { id, version } = await create("start");
  expect((await put(id, version + 1000, "mine")).outcome).toBe("conflict");
  expect((await read(id)).text).toBe("start");
});

test("every repeated write gives the first answer and changes nothing", async () => {
  const { id, version } = await create("one", "create-0000000001");
  const old = await put(id, version, "two", "save-000000000001");
  const copy = await put(id, version, "three", "conflict-00000001");
  later(MINUTE);
  const back = await good<Written>(act(`${id}/versions/${version}/restore`, old.version, "version-000000001"));
  const gone = await remove(id, back.version, "delete-0000000001");
  const again = await restore(id, "restore-000000001");
  await put(id, again.version, "last");
  const before = await everything();

  later(29 * DAY);
  expect(await create("one", "create-0000000001")).toEqual({ outcome: "saved", id, version });
  expect(await put(id, version, "two", "save-000000000001")).toEqual(old);
  expect(await put(id, version, "three", "conflict-00000001")).toEqual(copy);
  expect(await good(act(`${id}/versions/${version}/restore`, old.version, "version-000000001"))).toEqual(back);
  expect(await remove(id, back.version, "delete-0000000001")).toEqual(gone);
  expect(await restore(id, "restore-000000001")).toEqual(again);
  expect(await everything()).toEqual(before);
});

test("two equal writes at the same time are one write", async () => {
  const [a, b] = await Promise.all([create("one", "create-0000000001"), create("one", "create-0000000001")]);
  expect(a).toEqual(b);
  expect(await list()).toHaveLength(1);
});

test("a save ID that was used for something else is refused, and nothing is stored", async () => {
  const save = "used-000000000001";
  const { id, version } = await create("one", save);
  const other = await create("other");
  const before = await everything();
  await refused(send("POST", "/api/notes", { save, text: "two" }), 409, "save-id-used");
  await refused(send("PUT", `/api/notes/${id}`, { save, base: version, text: "one" }), 409, "save-id-used");
  await refused(send("PUT", `/api/notes/${other.id}`, { save, base: other.version, text: "two" }), 409, "save-id-used");
  await refused(act(`${id}/delete`, version, save), 409, "save-id-used");
  expect(await everything()).toEqual(before);
  // With a new ID the same text is saved.
  expect((await put(id, version, "two")).outcome).toBe("saved");
});

test("a save ID of a refused write can be used again", async () => {
  const missing = crypto.randomUUID();
  await refused(send("PUT", `/api/notes/${missing}`, { save: "again-00000000001", base: 1, text: "text" }), 404, "not-found");
  expect((await create("text", "again-00000000001")).outcome).toBe("saved");
});

test("a save with the same text makes no version and no copy, also from an old version", async () => {
  const { id, version } = await create("one");
  const now = await put(id, version, "two");
  for (const base of [now.version, version]) {
    expect(await put(id, base, "two")).toEqual({ outcome: "saved", id, version: now.version });
  }
  expect(await list()).toHaveLength(1);
  expect(await oldTexts(id)).toEqual(["one"]);
});

test("a repeated save with the same text stays harmless after a later save", async () => {
  const { id, version } = await create("one");
  const same = await put(id, version, "one", "same-000000000001");
  await put(id, version, "two");
  expect(await put(id, version, "one", "same-000000000001")).toEqual(same);
  expect(await list()).toHaveLength(1);
});

test("after 30 days a save ID is forgotten, and a repeat still loses no text", async () => {
  const { id, version } = await create("one", "create-0000000001");
  await put(id, version, "two", "save-000000000001");
  later(31 * DAY);
  expect(await runDurableObjectAlarm(notebook())).toBe(true);
  expect((await everything())[3]).toEqual([]);
  expect(await runInDurableObject(notebook(), (_, state) => state.storage.getAlarm())).toBeNull();
  // The text is still there: no change.
  expect((await put(id, version, "two", "save-000000000001")).outcome).toBe("saved");
  expect(await list()).toHaveLength(1);
  // A repeated create makes a second note.
  expect((await create("one", "create-0000000001")).id).not.toBe(id);
});

test("a version is kept at the first overwrite and then when the newest is more than 10 minutes old", async () => {
  let { id, version } = await create("0");
  const save = async (text: string) => ({ version } = await put(id, version, text));
  later(MINUTE);
  await save("1");
  later(9 * MINUTE);
  await save("9");
  later(MINUTE);
  await save("10");
  expect(await oldTexts(id)).toEqual(["0"]);
  later(1);
  await save("more than 10");
  expect(await oldTexts(id)).toEqual(["10", "0"]);
  // The time is when the text was new, not when it was kept.
  expect((await versions(id)).map((old) => old.savedAt)).toEqual([START + 11 * MINUTE, START]);
});

test("version 51 removes the oldest version, and only of its own note", async () => {
  const other = await create("other");
  await put(other.id, other.version, "other 2");
  let { id, version } = await create("0");
  for (let i = 1; i <= 50; i++) {
    later(11 * MINUTE);
    ({ version } = await put(id, version, String(i)));
  }
  expect(await versions(id)).toHaveLength(50);
  expect((await oldTexts(id)).at(-1)).toBe("0");
  later(11 * MINUTE);
  await put(id, version, "51");
  const texts = await oldTexts(id);
  expect(texts).toHaveLength(50);
  expect([texts[0], texts.at(-1)]).toEqual(["50", "1"]);
  expect(await oldTexts(other.id)).toEqual(["other"]);
});

test("a restore changes one note and no other, and can be undone", async () => {
  const other = await create("other");
  await put(other.id, other.version, "other 2");
  const { id, version } = await create("one");
  const two = await put(id, version, "two");
  const before = await read(other.id);
  const back = await good<Written>(act(`${id}/versions/${version}/restore`, two.version));
  expect(back).toMatchObject({ outcome: "saved", id });
  expect((await read(id)).text).toBe("one");
  expect(await read(other.id)).toEqual(before);
  expect(await oldTexts(other.id)).toEqual(["other"]);
  expect(await oldTexts(id)).toEqual(["two", "one"]);
  await good(act(`${id}/versions/${two.version}/restore`, back.version));
  expect((await read(id)).text).toBe("two");
});

test("a restore from an old version is refused", async () => {
  const { id, version } = await create("one");
  await put(id, version, "two");
  await refused(act(`${id}/versions/${version}/restore`, version), 409, "changed");
  await refused(act(`${id}/versions/12345/restore`, version), 404, "not-found");
  expect((await read(id)).text).toBe("two");
});

test("a restore of the oldest of 50 versions works", async () => {
  let { id, version } = await create("0");
  const first = version;
  for (let i = 1; i <= 50; i++) {
    later(11 * MINUTE);
    ({ version } = await put(id, version, String(i)));
  }
  await good(act(`${id}/versions/${first}/restore`, version));
  expect((await read(id)).text).toBe("0");
  expect((await oldTexts(id))[0]).toBe("50");
});

test("a deleted note is in its own list and can be restored with its history", async () => {
  const { id, version } = await create("one");
  const two = await put(id, version, "two");
  later(MINUTE);
  const gone = await remove(id, two.version);
  expect(gone.outcome).toBe("deleted");
  expect(await list()).toEqual([]);
  expect(await deleted()).toMatchObject([{ id, title: "two", deletedAt: START + MINUTE }]);
  // Another delete changes nothing.
  expect((await remove(id, two.version)).version).toBe(gone.version);
  expect(await restore(id)).toMatchObject({ outcome: "restored", id });
  expect(await read(id)).toMatchObject({ text: "two", deletedAt: null });
  expect(await deleted()).toEqual([]);
  expect(await oldTexts(id)).toEqual(["one"]);
});

test("edit, then a delete from the old version: the edit stays", async () => {
  const { id, version } = await create("one");
  await put(id, version, "edited");
  await refused(act(`${id}/delete`, version), 409, "changed");
  expect(await read(id)).toMatchObject({ text: "edited", deletedAt: null });
});

test("delete, then an edit from the version before: the note comes back", async () => {
  const { id, version } = await create("one");
  await remove(id, version);
  expect(await put(id, version, "edited")).toMatchObject({ outcome: "saved", id });
  expect(await read(id)).toMatchObject({ text: "edited", deletedAt: null });
  expect(await oldTexts(id)).toEqual(["one"]);
  expect(await list()).toHaveLength(1);
});

test("delete, then an edit from a much older version: the note comes back, and the deleted text is in its history", async () => {
  const { id, version } = await create("one");
  await remove(id, (await put(id, version, "two")).version);
  expect(await put(id, version, "edited")).toMatchObject({ outcome: "saved", id });
  expect((await read(id)).text).toBe("edited");
  expect(await oldTexts(id)).toEqual(["two", "one"]);
});

test("a save with the same text also brings a deleted note back", async () => {
  const { id, version } = await create("one");
  await remove(id, version);
  await put(id, version, "one");
  expect(await list()).toMatchObject([{ id, updatedAt: START }]);
});

test("a delete and its undo make no conflict for a device that saw neither", async () => {
  const { id, version } = await create("one");
  await remove(id, version);
  await restore(id);
  expect((await put(id, version, "edited")).outcome).toBe("saved");
});

test("a deleted note goes away after 30 days with its history, and only its number stays", async () => {
  const stays = await create("stays");
  const { id, version } = await create("one");
  const two = await put(id, version, "two");
  const gone = await remove(id, two.version);
  later(30 * DAY - 1);
  await runDurableObjectAlarm(notebook());
  expect(await deleted()).toHaveLength(1);
  expect((await everything())[3]).toHaveLength(4);
  // The alarm set itself again for the exact time.
  expect(await runInDurableObject(notebook(), (_, state) => state.storage.getAlarm())).toBe(START + 30 * DAY);
  later(1);
  await runDurableObjectAlarm(notebook());
  expect(await deleted()).toEqual([]);
  await refused(send("GET", `/api/notes/${id}`), 410, "gone");
  await refused(send("GET", `/api/notes/${id}/versions`), 404, "not-found");
  await refused(send("GET", `/api/notes/${id}/versions/${version}`), 404, "not-found");
  await refused(act(`${id}/restore`), 404, "not-found");
  const [notes, old, removed] = await everything();
  expect([notes!.length, old, removed]).toEqual([1, [], [{ id, version: START + 30 * DAY }]]);
  expect(await changes(gone.version)).toMatchObject({ full: false, notes: [], removed: [id] });
  expect((await list()).map((note) => note.id)).toEqual([stays.id]);
  // An edit from a device that was away brings the note back.
  expect(await put(id, version, "late edit")).toMatchObject({ outcome: "saved", id });
  expect((await read(id)).text).toBe("late edit");
  expect((await changes(gone.version)).removed).toEqual([]);
});

test("a delete soon after a save still gets the earlier alarm", async () => {
  const { id, version } = await create("one");
  await remove(id, version);
  expect(await runInDurableObject(notebook(), (_, state) => state.storage.getAlarm())).toBe(START + 30 * DAY);
});

test("changes since a number", async () => {
  const a = await create("a");
  const b = await create("b");
  expect(b.version).toBeGreaterThan(a.version);
  expect(await changes(b.version)).toEqual({ number: b.version, full: false, notes: [], removed: [], check: await checkOf([a, b]) });
  const gone = await remove(a.id, a.version);
  const news = await changes(b.version);
  expect(news).toMatchObject({ number: gone.version, notes: [{ id: a.id, deletedAt: START }] });
  // One entry for each note, however old the number is.
  await put(b.id, b.version, "b2");
  expect((await changes(1)).notes.map((note) => note.id)).toEqual([a.id, b.id]);
  // The first question, and a number from before an emergency restore, get everything.
  for (const since of [0, news.number + DAY]) expect(await changes(since)).toMatchObject({ full: true, notes: [{ id: a.id }, { id: b.id }] });
});

test("a device learns of an emergency restore, also after later writes", async () => {
  /** What a device does with the answers. */
  const known = new Map<string, number>();
  let number = 0;
  const follow = async (since = number): Promise<Changes> => {
    const news = await changes(since);
    if (news.full) known.clear();
    for (const note of news.notes) known.set(note.id, note.version);
    for (const id of news.removed) known.delete(id);
    number = news.number;
    const same = news.check === (await checkOf([...known].map(([id, version]) => ({ id, version }))));
    return same ? news : follow(0);
  };
  const a = await create("a");
  const tables = ["notes", "note_versions", "removed_notes", "answers"];
  const backup = await everything();
  later(MINUTE);
  await put(a.id, a.version, "a, rolled back later");
  await create("lost later");
  expect((await follow()).full).toBe(true);
  later(MINUTE);
  await create("b");
  // Without a restore the short answer is enough.
  expect((await follow()).full).toBe(false);
  // The restore puts back every table, and nothing in the object says so.
  await runInDurableObject(notebook(), (_, { storage: { sql } }) => {
    tables.forEach((table, i) => {
      sql.exec(`DELETE FROM ${table}`);
      for (const row of backup[i]!) sql.exec(`INSERT INTO ${table} VALUES (${Object.keys(row).map(() => "?").join()})`, ...Object.values(row));
    });
  });
  await evictDurableObject(notebook());
  later(MINUTE);
  const c = await create("c");
  expect((await changes(number)).full).toBe(false);
  expect((await follow()).full).toBe(true);
  expect(known).toEqual(new Map([[a.id, a.version], [c.id, c.version]]));
});

test("a clock that went back does not stop the history", async () => {
  let { id, version } = await create("one");
  ({ version } = await put(id, version, "two"));
  later(-DAY);
  ({ version } = await put(id, version, "three"));
  // From now on the pause counts from the new time.
  ({ version } = await put(id, version, "four"));
  expect(await oldTexts(id)).toEqual(["two", "one"]);
});

test("numbers go up when the clock goes back and after a new start", async () => {
  const a = await create("a");
  await evictDurableObject(notebook());
  later(-DAY);
  expect((await create("b")).version).toBe(a.version + 1);
});

test("a note of 1 MB is saved and a larger one is refused, in bytes and not in letters", async () => {
  const text = "ক".repeat(Math.floor(MAX_NOTE / 3)) + "x".repeat(MAX_NOTE % 3);
  const { id, version } = await create(text);
  expect((await read(id)).text === text).toBe(true);
  await refused(send("POST", "/api/notes", { save: newId(), text: `${text}x` }), 413, "too-large");
  await refused(send("PUT", `/api/notes/${id}`, { save: newId(), base: version, text: `${text}x` }), 413, "too-large");
  // JSON writes each of these bytes as six.
  expect((await create("\u0001".repeat(MAX_NOTE))).outcome).toBe("saved");
});

test("a body without an end is not read to the end", async () => {
  let sent = 0;
  const body = new ReadableStream({
    pull(controller) {
      sent += 1_000_000;
      controller.enqueue(new Uint8Array(1_000_000).fill(32));
    },
  });
  await refused(ask("/api/notes", { as: DEVICE, method: "POST", body }), 413, "too-large");
  expect(sent).toBeLessThan(10_000_000);
});

test("text that is not Unicode is refused", async () => {
  await refused(ask("/api/notes", { as: DEVICE, method: "POST", body: `{"save":"${newId()}","text":"a\\ud800"}` }), 400, "not-unicode");
  const bytes = new Uint8Array([...new TextEncoder().encode(`{"save":"${newId()}","text":"`), 0xff, 0x22, 0x7d]);
  await refused(ask("/api/notes", { as: DEVICE, method: "POST", body: bytes }), 400, "bad-request");
  expect(await list()).toEqual([]);
});

test("a wrong body is refused, without a part of it in the answer", async () => {
  const { id, version } = await create("one");
  const save = newId();
  const bad = [
    "", "secret words", "null", "[]", '"secret"', { text: "a" }, { save: "short", text: "a" }, { save: 1, text: "a" }, { save: "x".repeat(65), text: "a" },
    { save: "secret words with spaces", text: "a" }, { save }, { save, text: null }, { save, text: ["a"] }, { save, text: 1, error: "not-found" },
  ];
  for (const body of bad) {
    const answer = await ask("/api/notes", { as: DEVICE, method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
    expect([body, answer.status]).toEqual([body, 400]);
    expect(await answer.text()).not.toContain("secret");
  }
  for (const base of [undefined, null, "1", 0, -1, 1.5, 2 ** 53, [version]]) {
    await refused(send("PUT", `/api/notes/${id}`, { save, base, text: "a" }), 400, "bad-request");
    await refused(send("POST", `/api/notes/${id}/delete`, { save, base }), 400, "bad-request");
    await refused(send("POST", `/api/notes/${id}/versions/${version}/restore`, { save, base }), 400, "bad-request");
  }
  expect(await list()).toHaveLength(1);
});

test("a wrong address or method is refused", async () => {
  const { id } = await create("one");
  for (const path of ["notes/", "notes/1", `notes/${id.toUpperCase()}x`, `notes/${id}/`, `notes/${id}/versions/-1`, `notes/${id}/versions/x`, `notes/${id}'`, "changes/x", "changes/", "changes/-1"]) {
    await refused(send("GET", `/api/${path}`), 404, "not-found");
  }
  for (const [method, path, allow] of [["DELETE", `notes/${id}`, "GET, PUT"], ["GET", `notes/${id}/delete`, "POST"], ["POST", "download", "GET"], ["PATCH", "notes", "GET, POST"]] as const) {
    const answer = await send(method, `/api/${path}`);
    expect([answer.status, answer.headers.get("Allow")]).toEqual([405, allow]);
  }
});

test("a failure gives status 500 and no text of a note in the answer or the log", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const { id, version } = await create("one");
  await runInDurableObject(notebook(), (_, state) => void state.storage.sql.exec("CREATE TRIGGER broken BEFORE UPDATE ON notes BEGIN SELECT raise(ABORT, 'secret'); END"));
  const before = await everything();
  await refused(send("PUT", `/api/notes/${id}`, { save: newId(), base: version, text: "words" }), 500, "failed");
  expect(log.mock.calls).toEqual([["A request to the notebook failed:", "Error"]]);
  // The whole save is undone, also the version that was kept before the failure.
  expect(await everything()).toEqual(before);
  expect((await get<NoteList>("/api/notes")).number).toBe(version);
  log.mockRestore();
});

test("a usual save writes 2 rows, one that keeps a version 3, and 4 when the history is full", async () => {
  let { id, version } = await create("one");
  const save = (text: string) =>
    runInDurableObject(notebook(), async (object, { storage }) => {
      const exec = vi.spyOn(storage.sql, "exec");
      ({ version } = (await object.save(WHO, id, newId(), version, text)) as Written);
      const rows = exec.mock.results.reduce((sum, { value }) => sum + (value as SqlStorageCursor<never>).rowsWritten, 0);
      exec.mockRestore();
      return rows;
    });
  expect(await save("two")).toBe(3);
  expect(await save("three")).toBe(2);
  await runInDurableObject(notebook(), (_, { storage: { sql } }) => {
    for (let i = 1; i < 50; i++) sql.exec("INSERT INTO note_versions VALUES (?, ?, 0, 0, '')", id, i);
  });
  later(11 * MINUTE);
  expect(await save("four")).toBe(4);
});
