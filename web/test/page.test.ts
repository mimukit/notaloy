import { expect, test } from "vitest";
import { readAnswer } from "../src/page/server";
import { fullTime, shortTime } from "../src/page/time";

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
