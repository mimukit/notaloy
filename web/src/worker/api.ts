import { MAX_NOTE, MAX_TOKEN_NAME, MAX_WORDS, type Me, type Problem, type Refusal, TAKE_BACK } from "../shared/api";
import { readBytes } from "./body";
import type { Env } from "./env";
import type { Visitor } from "./login";
import { LIVE_SESSION, LIVE_UNTIL, type Notebook } from "./notebook";
import { END_COOKIE, hashOf, newKey, TOKEN_START } from "./password";

const PROBLEMS: Record<Problem, [status: number, message: string]> = {
  "bad-request": [400, "This request has a missing or wrong value."],
  "not-unicode": [400, "This text is not valid Unicode, so it was not saved."],
  "not-found": [404, "Not found"],
  gone: [410, "This note was deleted more than 30 days ago."],
  "persons-only": [403, "Only a signed-in person can do this."],
  "too-old": [400, "Cloudflare can only go back to a time in the last 30 days."],
  "no-recovery": [501, "Cloudflare's recovery did not accept this. It works only on a deployed copy. Nothing was changed."],
  "wrong-method": [405, "This address does not know this method."],
  changed: [409, "This note has a newer text, so nothing was done."],
  "save-id-used": [409, "This save ID belongs to another write, so nothing was saved. Send it again with a new ID."],
  "too-large": [413, "This note is larger than 1 MB, so it was not saved."],
  "signed-out": [403, "Sign in first."],
  failed: [500, "Something went wrong. Send the same request again."],
};

function refuse(error: Problem, headers?: HeadersInit): Response {
  const [status, message] = PROBLEMS[error];
  return Response.json({ error, message }, { status, headers });
}

/** The values of a write. Only those that the address needs are there, and they are checked. */
interface Body {
  save: string;
  base: number;
  text: string;
  words: string;
  name: string;
  to: string;
  confirm: string;
}

// JSON can write one byte of text as six, such as `\u0001`.
const MAX_BODY = 6 * MAX_NOTE + 1000;

const isBookmark = (value: string) => /^[\w-]{20,200}$/.test(value);

const CHECKS: Record<keyof Body, (value: unknown) => Problem | null> = {
  save: (value) => (typeof value === "string" && /^[\w-]{16,64}$/.test(value) ? null : "bad-request"),
  base: (value) => (Number.isSafeInteger(value) && (value as number) > 0 ? null : "bad-request"),
  text: (value) => {
    if (typeof value !== "string") return "bad-request";
    // Half of a surrogate pair has no form in UTF-8, so the database would change it.
    if (!value.isWellFormed()) return "not-unicode";
    return new TextEncoder().encode(value).length > MAX_NOTE ? "too-large" : null;
  },
  name: (value) => (typeof value === "string" && value.trim() && value.length <= MAX_TOKEN_NAME && value.isWellFormed() ? null : "bad-request"),
  // A time with its time zone, or a bookmark of Cloudflare. A time without a zone would mean another one here than on the device.
  to: (value) =>
    typeof value === "string" && (isBookmark(value) || (/^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/.test(value) && Date.parse(value))) ? null : "bad-request",
  confirm: (value) => (value === TAKE_BACK ? null : "bad-request"),
  words: (value) => (typeof value === "string" && value.length <= MAX_WORDS && value.isWellFormed() ? null : "bad-request"),
};

async function readBody(request: Request, needs: (keyof Body)[]): Promise<Body | Refusal> {
  const bytes = await readBytes(request, MAX_BODY);
  if ("error" in bytes) return bytes;
  let sent: Partial<Body> | null;
  try {
    sent = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    // The text of this error holds a part of the note.
    return { error: "bad-request" };
  }
  const body: Partial<Body> = {};
  for (const name of needs) {
    const error = CHECKS[name](sent?.[name]);
    if (error) return { error };
    Object.assign(body, { [name]: sent![name] });
  }
  return body as Body;
}

interface Call {
  env: Env;
  visitor: Visitor;
  notebook: DurableObjectStub<Notebook>;
  body: Body;
  id: string;
  version: number;
}
type Answer = object | ReadableStream<Uint8Array>;
interface Route {
  method: string;
  path: RegExp;
  needs: (keyof Body)[];
  run: (call: Call) => Promise<Answer>;
  /** Who may ask. A session is a person with the built-in login. For anybody else its addresses do not exist. */
  who: "all" | "person" | "session";
}

function route(method: string, path: string, needs: (keyof Body)[], run: Route["run"], who: Route["who"] = "all"): Route {
  const pattern = path.replace(":id", "(?<id>[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})").replace(":version", "(?<version>[0-9]{1,15})");
  return { method, path: new RegExp(`^${pattern}$`), needs, run, who };
}

const signedOut = (answer: object) => ("error" in answer ? answer : Response.json(answer, { headers: { "Set-Cookie": END_COOKIE } }));

const ROUTES = [
  route("GET", "/api/notes", [], ({ notebook }) => notebook.list()),
  route("POST", "/api/notes", ["save", "text"], ({ notebook, visitor, body }) => notebook.create(visitor, body.save, body.text)),
  route("GET", "/api/notes/:id", [], ({ notebook, id }) => notebook.read(id)),
  route("PUT", "/api/notes/:id", ["save", "base", "text"], ({ notebook, visitor, id, body }) => notebook.save(visitor, id, body.save, body.base, body.text)),
  route("POST", "/api/notes/:id/delete", ["save", "base"], ({ notebook, visitor, id, body }) => notebook.remove(visitor, id, body.save, body.base)),
  route("POST", "/api/notes/:id/restore", ["save"], ({ notebook, visitor, id, body }) => notebook.restore(visitor, id, body.save)),
  route("GET", "/api/notes/:id/versions", [], ({ notebook, id }) => notebook.versions(id)),
  route("GET", "/api/notes/:id/versions/:version", [], ({ notebook, id, version }) => notebook.version(id, version)),
  route("POST", "/api/notes/:id/versions/:version/restore", ["save", "base"], ({ notebook, visitor, id, version, body }) =>
    notebook.restoreVersion(visitor, id, version, body.save, body.base),
  ),
  // Not in the address, because an address can reach a log.
  route("POST", "/api/search", ["words"], ({ notebook, visitor, body }) => notebook.search(visitor, body.words)),
  route("GET", "/api/deleted", [], ({ notebook }) => notebook.deleted()),
  route("GET", "/api/changes/:version", [], ({ notebook, version }) => notebook.changes(version)),
  route("GET", "/api/download", [], ({ notebook }) => notebook.download()),
  route("POST", "/api/emergency-restore", ["to", "confirm"], ({ notebook, visitor, body: { to } }) => notebook.takeBack(visitor, isBookmark(to) ? to : Date.parse(to)), "person"),

  route("GET", "/api/logins", [], ({ notebook }) => notebook.logins(), "session"),
  route("POST", "/api/logins", ["name"], async ({ notebook, visitor, body, env }) => {
    const token = TOKEN_START + newKey();
    const made = await notebook.addToken(visitor, await hashOf(token, env.APP_PASSWORD!), body.name.trim());
    return "error" in made ? made : { ...made, token };
  }, "session"),
  route("POST", "/api/logins/:id/end", [], ({ notebook, visitor, id }) => notebook.endLogin(visitor, id), "session"),
  route("POST", "/api/logins/end", [], async ({ notebook, visitor }) => signedOut(await notebook.endSessions(visitor)), "session"),
  route("POST", "/api/sign-out", [], async ({ notebook, visitor }) => signedOut(await notebook.endLogin(visitor, visitor.session!)), "session"),
];

const ZIP = { "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="notaloy-notes.zip"' };

async function routed(request: Request, path: string, env: Env, visitor: Visitor, notebook: DurableObjectStub<Notebook>): Promise<Response> {
  const here = ROUTES.filter((route) => route.path.test(path) && (route.who !== "session" || visitor.session));
  if (!here.length) return refuse("not-found");
  const found = here.find((route) => route.method === request.method);
  if (!found) return refuse("wrong-method", { Allow: here.map((route) => route.method).join(", ") });
  if (found.who !== "all" && visitor.kind !== "person") return refuse("persons-only");
  const body = found.needs.length ? await readBody(request, found.needs) : ({} as Body);
  if ("error" in body) return refuse(body.error as Problem);
  const { id = "", version } = found.path.exec(path)!.groups ?? {};
  const answer = await found.run({ env, visitor, notebook, body, id, version: Number(version) });
  if (answer instanceof Response) return answer;
  if (answer instanceof ReadableStream) return new Response(answer, { headers: ZIP });
  return "error" in answer ? refuse(answer.error as Problem) : Response.json(answer);
}

export const isWebSocket = (request: Request) => request.headers.get("Upgrade")?.toLowerCase() === "websocket";

/** Answers a request to `/api/`. Its sender has a valid login. */
export async function api(request: Request, url: URL, env: Env, visitor: Visitor): Promise<Response> {
  const notebook = env.NOTEBOOK.getByName("notebook");
  if (url.pathname === "/api/me" && request.method === "GET") {
    const { kind, name, session } = visitor;
    return Response.json({ kind, name, session } satisfies Me);
  }
  if (url.pathname === "/api/live") {
    if (!isWebSocket(request)) return new Response("This address needs a WebSocket.", { status: 426 });
    // A program asks for changes when it needs them. Only the page listens.
    if (visitor.kind !== "person") return new Response("Only the page can open a WebSocket.", { status: 403 });
    const onward = new Request(request);
    onward.headers.set(LIVE_UNTIL, String(visitor.until));
    onward.headers.set(LIVE_SESSION, visitor.session ?? "");
    return notebook.fetch(onward);
  }
  try {
    return await routed(request, url.pathname, env, visitor, notebook);
  } catch (error) {
    // Only the kind of the error, because its message could hold a part of a note.
    console.error("A request to the notebook failed:", error instanceof Error ? error.name : "unknown");
    return refuse("failed");
  }
}
