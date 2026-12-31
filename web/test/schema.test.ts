import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import { CHANGES, migrate } from "../src/worker/schema";
import { WHO } from "./ask";

const inObject = <T>(name: string, run: (storage: DurableObjectStorage) => T) =>
  runInDurableObject(env.NOTEBOOK.getByName(name), (_, state) => run(state.storage));
const numbers = (storage: DurableObjectStorage) => storage.sql.exec("SELECT number FROM schema_changes ORDER BY number").toArray().map((row) => row.number);

test("a new object has every change", async () => {
  expect(await inObject("new", numbers)).toEqual(CHANGES.map((_, i) => i + 1));
});

test("only the missing changes are applied, and the notes stay", async () => {
  const next = [...CHANGES, "ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0", "CREATE TABLE extra (a)"];
  await env.NOTEBOOK.getByName("old").create(WHO, "create-0000000001", "kept");
  await inObject("old", (storage) => {
    migrate(storage, next.slice(0, -1));
    expect(storage.sql.exec("SELECT text, pinned FROM notes").one()).toEqual({ text: "kept", pinned: 0 });
    // A second `ALTER TABLE` would fail.
    migrate(storage, next);
    expect(numbers(storage)).toEqual(next.map((_, i) => i + 1));
    // An older Worker finds a newer schema and leaves it alone.
    migrate(storage);
    expect(numbers(storage)).toHaveLength(next.length);
  });
});

test("a change that fails leaves nothing behind", async () => {
  await inObject("broken", (storage) => {
    expect(() => migrate(storage, [...CHANGES, "CREATE TABLE half (a); INSERT INTO nowhere VALUES (1)"])).toThrow();
    expect(numbers(storage)).toHaveLength(CHANGES.length);
    expect(storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'half'").toArray()).toEqual([]);
  });
});
