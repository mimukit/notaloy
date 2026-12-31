import { MAX_NOTE, MAX_WORDS, type Problem, type Refusal } from "../shared/api";
import type { Env } from "./env";
import type { Visitor } from "./login";
import { LIVE_UNTIL, type Notebook } from "./notebook";

const PROBLEMS: Record<Problem, [status: number, message: string]> = {
  "bad-request": [400, "This request has a missing or wrong value."],
  "not-unicode": [400, "This text is not valid Unicode, so it was not saved."],
  "not-found": [404, "Not found"],
  gone: [410, "This note was deleted more than 30 days ago."],
  "wrong-method": [405, "This address does not know this method."],
  changed: [409, "This note has a newer text, so nothing was done."],
  "save-id-used": [409, "This save ID belongs to another write, so nothing was saved. Send it again with a new ID."],
  "too-large": [413, "This note is larger than 1 MB, so it was not saved."],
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
}

// JSON can write one byte of text as six, such as `\u0001`.
const MAX_BODY = 6 * MAX_NOTE + 1000;

async function readBytes(request: Request): Promise<Uint8Array | Refusal> {
  if (Number(request.headers.get("Content-Length")) > MAX_BODY) return { error: "too-large" };
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of request.body ?? []) {
    size += part.length;
    if (size > MAX_BODY) return { error: "too-large" };
    parts.push(part);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

const CHECKS: Record<keyof Body, (value: unknown) => Problem | null> = {
  save: (value) => (typeof value === "string" && /^[\w-]{16,64}$/.test(value) ? null : "bad-request"),
  base: (value) => (Number.isSafeInteger(value) && (value as number) > 0 ? null : "bad-request"),
  text: (value) => {
    if (typeof value !== "string") return "bad-request";
    // Half of a surrogate pair has no form in UTF-8, so the database would change it.
    if (!value.isWellFormed()) return "not-unicode";
    return new TextEncoder().encode(value).length > MAX_NOTE ? "too-large" : null;
  },
  words: (value) => (typeof value === "string" && value.length <= MAX_WORDS && value.isWellFormed() ? null : "bad-request"),
};

async function readBody(request: Request, needs: (keyof Body)[]): Promise<Body | Refusal> {
  const bytes = await readBytes(request);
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
}

function route(method: string, path: string, needs: (keyof Body)[], run: Route["run"]): Route {
  const pattern = path.replace(":id", "(?<id>[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})").replace(":version", "(?<version>[0-9]{1,15})");
  return { method, path: new RegExp(`^${pattern}$`), needs, run };
}

const ROUTES = [
  route("GET", "/api/notes", [], ({ notebook }) => notebook.list()),
  route("POST", "/api/notes", ["save", "text"], ({ notebook, body }) => notebook.create(body.save, body.text)),
  route("GET", "/api/notes/:id", [], ({ notebook, id }) => notebook.read(id)),
  route("PUT", "/api/notes/:id", ["save", "base", "text"], ({ notebook, id, body }) => notebook.save(id, body.save, body.base, body.text)),
  route("POST", "/api/notes/:id/delete", ["save", "base"], ({ notebook, id, body }) => notebook.remove(id, body.save, body.base)),
  route("POST", "/api/notes/:id/restore", ["save"], ({ notebook, id, body }) => notebook.restore(id, body.save)),
  route("GET", "/api/notes/:id/versions", [], ({ notebook, id }) => notebook.versions(id)),
  route("GET", "/api/notes/:id/versions/:version", [], ({ notebook, id, version }) => notebook.version(id, version)),
  route("POST", "/api/notes/:id/versions/:version/restore", ["save", "base"], ({ notebook, id, version, body }) =>
    notebook.restoreVersion(id, version, body.save, body.base),
  ),
  // Not in the address, because an address can reach a log.
  route("POST", "/api/search", ["words"], ({ notebook, body }) => notebook.search(body.words)),
  route("GET", "/api/deleted", [], ({ notebook }) => notebook.deleted()),
  route("GET", "/api/changes/:version", [], ({ notebook, version }) => notebook.changes(version)),
  route("GET", "/api/download", [], ({ notebook }) => notebook.download()),
];

const ZIP = { "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="notaloy-notes.zip"' };

async function notes(request: Request, path: string, notebook: DurableObjectStub<Notebook>): Promise<Response> {
  const here = ROUTES.filter((route) => route.path.test(path));
  if (!here.length) return refuse("not-found");
  const found = here.find((route) => route.method === request.method);
  if (!found) return refuse("wrong-method", { Allow: here.map((route) => route.method).join(", ") });
  const body = found.needs.length ? await readBody(request, found.needs) : ({} as Body);
  if ("error" in body) return refuse(body.error as Problem);
  const { id = "", version } = found.path.exec(path)!.groups ?? {};
  const answer = await found.run({ notebook, body, id, version: Number(version) });
  if (answer instanceof ReadableStream) return new Response(answer, { headers: ZIP });
  return "error" in answer ? refuse(answer.error as Problem) : Response.json(answer);
}

export const isWebSocket = (request: Request) => request.headers.get("Upgrade")?.toLowerCase() === "websocket";

/** Answers a request to `/api/`. Its sender has a valid login. */
export async function api(request: Request, url: URL, env: Env, visitor: Visitor): Promise<Response> {
  const notebook = env.NOTEBOOK.getByName("notebook");
  if (url.pathname === "/api/me" && request.method === "GET") return Response.json({ kind: visitor.kind, name: visitor.name });
  if (url.pathname === "/api/live") {
    if (!isWebSocket(request)) return new Response("This address needs a WebSocket.", { status: 426 });
    // A program asks for changes when it needs them. Only the page listens.
    if (visitor.kind !== "person") return new Response("Only the page can open a WebSocket.", { status: 403 });
    const onward = new Request(request);
    onward.headers.set(LIVE_UNTIL, String(visitor.until));
    return notebook.fetch(onward);
  }
  try {
    return await notes(request, url.pathname, notebook);
  } catch (error) {
    // Only the kind of the error, because its message could hold a part of a note.
    console.error("A request to the notebook failed:", error instanceof Error ? error.name : "unknown");
    return refuse("failed");
  }
}
