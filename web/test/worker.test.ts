import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import worker from "../src/worker/index";
import { DEVICE, PERSON, token } from "./access";

const HOME = "https://notes.example.com";

async function ask(path: string, { as, ...init }: RequestInit & { as?: typeof PERSON | typeof DEVICE } = {}, bindings = env) {
  const headers = new Headers(init.headers);
  if (as) headers.set("Cf-Access-Jwt-Assertion", await token(as));
  return worker.fetch(new Request(HOME + path, { ...init, headers }) as Parameters<typeof worker.fetch>[0], bindings);
}
const socket = (headers: Record<string, string> = {}) => ({ headers: { Upgrade: "websocket", ...headers } });

test("without a login every address is refused, also one that does not exist", async () => {
  for (const path of ["/", "/index.html", "/main.js", "/editor.js", "/markdown.wasm", "/api/me", "/api/live", "/nothing"]) {
    const answer = await ask(path);
    expect([path, answer.status, await answer.text()]).toEqual([path, 403, "Sign in first."]);
  }
});

test("without the settings of the login even a good token is refused", async () => {
  for (const missing of [{ TEAM_DOMAIN: undefined }, { POLICY_AUD: undefined }, { TEAM_DOMAIN: "", POLICY_AUD: "" }]) {
    expect((await ask("/api/me", { as: PERSON }, { ...env, ...missing })).status).toBe(503);
  }
});

test("the API says who is signed in", async () => {
  expect(await (await ask("/api/me", { as: PERSON })).json()).toEqual({ kind: "person", name: "you@example.com" });
  expect(await (await ask("/api/me", { as: DEVICE })).json()).toEqual({ kind: "device", name: "0123.access" });
});

test("a write from another site is refused", async () => {
  const write = (as: typeof PERSON | typeof DEVICE, origin?: string) =>
    ask("/api/nothing", { as, method: "POST", headers: origin === undefined ? {} : { Origin: origin } });
  expect((await write(PERSON, "https://evil.example")).status).toBe(403);
  expect((await write(PERSON, "null")).status).toBe(403);
  expect((await write(PERSON)).status).toBe(403);
  expect((await write(DEVICE, "https://evil.example")).status).toBe(403);
  // These pass the check, and then find nothing.
  expect((await write(PERSON, HOME)).status).toBe(404);
  expect((await write(DEVICE)).status).toBe(404);
});

test("a WebSocket opens with a login", async () => {
  const answer = await ask("/api/live", { as: PERSON, ...socket({ Origin: HOME }) });
  expect(answer.status).toBe(101);
  const page = answer.webSocket!;
  const first = new Promise((resolve) => page.addEventListener("message", (event) => resolve(event.data)));
  page.accept();
  expect(await first).toBe('{"type":"hello"}');
  page.close();
});

test("a WebSocket is refused without a login and from another site", async () => {
  expect((await ask("/api/live", socket({ Origin: HOME }))).status).toBe(403);
  expect((await ask("/api/live", { as: PERSON, ...socket({ Origin: "https://evil.example" }) })).status).toBe(403);
  expect((await ask("/api/live", { as: PERSON, ...socket() })).status).toBe(403);
  expect((await ask("/api/live", { as: PERSON })).status).toBe(426);
});

test("every answer has the security headers", async () => {
  for (const answer of [await ask("/"), await ask("/api/me", { as: PERSON })]) {
    expect(answer.headers.get("Content-Security-Policy")).toMatch(/default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; .*frame-ancestors 'none'/);
    expect(answer.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(answer.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(answer.headers.get("Cache-Control")).toBe("no-store");
  }
});
