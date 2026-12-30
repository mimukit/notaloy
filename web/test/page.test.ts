import { afterEach, expect, test, vi } from "vitest";
import { api, readAnswer } from "../src/page/server";
import { fullTime, shortTime } from "../src/page/time";

afterEach(() => void vi.unstubAllGlobals());

test.each([
  ["a redirect to the login page", new Response(null, { status: 302, headers: { Location: "https://team.example.com" } }), "signed-out"],
  ["a page of HTML in the place of an answer", new Response("<p>Sign in</p>", { headers: { "Content-Type": "text/html" } }), "signed-out"],
  ["401", new Response("", { status: 401 }), "signed-out"],
  ["403", new Response("Sign in first.", { status: 403 }), "signed-out"],
  ["an error page of Cloudflare", new Response("<p>502</p>", { status: 502, headers: { "Content-Type": "text/html" } }), "failed"],
  ["a refusal", Response.json({ error: "too-large" }, { status: 413 }), "too-large"],
])("%s", async (_, response, error) => expect(await readAnswer(response)).toEqual({ error }));

test("a good answer comes back as it is", async () => {
  expect(await readAnswer(Response.json({ id: "a" }))).toEqual({ id: "a" });
});

test.each([null, {}, [], "saved", { outcome: "saved", id: "a" }, { outcome: "saved", id: "", version: 5 }, { outcome: "saved", id: "a", version: "5" }, { id: "a", version: 5 }, { outcome: "saved", id: "b", version: 5 }, { outcome: "conflict", id: "a", version: 5 }, { error: "changed", outcome: "saved", id: "a", version: 5 }])(
  "%j never counts as saved",
  async (body) => {
    vi.stubGlobal("fetch", async () => Response.json(body));
    expect(await api.write({ save: "s", id: "a", base: 1, text: "x" }, false)).toEqual({ error: "failed" });
  },
);

test("answers without the asked note are no notes", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ id: "b", version: 5, text: "x", notes: [{}], versions: [null] }));
  expect(await Promise.all([api.read("a"), api.list(), api.versions("a"), api.version("a", 4)])).toEqual(Array(4).fill({ error: "failed" }));
});

test("an action without an answer goes out again with the same ID, also when the user repeats it", async () => {
  const saves: string[] = [];
  let works = false;
  vi.stubGlobal("fetch", async (_: string, { body }: { body: string }) => {
    saves.push(JSON.parse(body).save);
    if (!works) throw new TypeError("lost");
    return Response.json({ outcome: "deleted", id: "a", version: 6 });
  });
  expect(await api.remove("a", 5)).toEqual({ error: "offline" });
  works = true;
  expect(await api.remove("a", 5)).toMatchObject({ outcome: "deleted" });
  expect([saves.length, new Set(saves).size]).toEqual([3, 1]);
  await api.remove("a", 5);
  expect(new Set(saves).size).toBe(2);
});

test("times are short", () => {
  const at = (...parts: [number, number, number, number, number]) => new Date(...parts).getTime();
  const now = at(2026, 11, 31, 15, 0);
  const cases: [number, string, string][] = [
    [at(2026, 11, 31, 0, 0), "Today 00:00", "Today 00:00"],
    [at(2026, 11, 30, 23, 59), "Yesterday", "Yesterday 23:59"],
    [at(2026, 11, 28, 9, 5), "Mon", "Mon 09:05"],
    [at(2026, 11, 24, 9, 5), "24 Dec", "24 Dec 09:05"],
    [at(2025, 11, 24, 9, 5), "24 Dec 2025", "24 Dec 2025 09:05"],
    // A clock of the server that is ahead
    [now + 5000, "Today 15:00", "Today 15:00"],
  ];
  for (const [time, short, full] of cases) expect([shortTime(time, now), fullTime(time, now)]).toEqual([short, full]);
});
