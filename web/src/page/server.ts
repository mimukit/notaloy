// Asks the server. Every answer that is not from the app itself, such as the login page of Access, means something here.
import type { Changes, Found, LoginEntry, Me, NewToken, Note, NoteList, OldVersion, Problem, Written } from "../shared/api.ts";
import type { Failure, Server, Write } from "./outbox.ts";

/** A normal page load. Without a valid login it goes through the login page first. */
export const SIGN_IN = "/";
/** Only with Cloudflare Access. The built-in login has `api.signOut`. */
export const SIGN_OUT = "/cdn-cgi/access/logout";

const TIME_LIMIT = 60_000;
/** A browser refuses a larger body for a request that may outlive its page. */
const KEEPALIVE_LIMIT = 60_000;

export type Answer<T> = T | Failure;
export const failed = <T extends object>(answer: Answer<T>): answer is Failure => "error" in answer;

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;
const isVersion = ({ version }: Fields) => Number.isSafeInteger(version) && (version as number) > 0;
const isKnown = (value: unknown): value is Fields => isObject(value) && typeof value.id === "string" && value.id !== "" && isVersion(value);
const isList = ({ notes }: Fields) => Array.isArray(notes) && notes.every(isKnown);
const isEnded = ({ ended }: Fields) => Number.isSafeInteger(ended);
const OUTCOMES: unknown[] = ["saved", "conflict", "deleted", "restored"] satisfies Written["outcome"][];
/** Only a conflict answers with another note than the one that was asked for. */
const isWritten = (id: string | null) => (body: Fields) =>
  isKnown(body) && OUTCOMES.includes(body.outcome) && (id === null || (body.id === id) === (body.outcome !== "conflict"));

/**
 * What an answer means. An ended login shows as a redirect to another site, as a refusal, or as a page of HTML. An
 * answer that `fits` does not accept says nothing, so nothing counts as saved because of it.
 */
export async function readAnswer<T>(response: Response, fits: (body: Fields) => boolean = () => true): Promise<Answer<T>> {
  const { type, status } = response;
  if (type === "opaqueredirect" || type === "opaque" || (status >= 300 && status < 400) || status === 401 || status === 403) return { error: "signed-out" };
  if (!response.headers.get("Content-Type")?.startsWith("application/json")) return { error: response.ok ? "signed-out" : "failed" };
  const body: unknown = await response.json().catch(() => null);
  if (!isObject(body)) return { error: "failed" };
  if (!response.ok) return { error: (body.error as Problem | undefined) ?? "failed" };
  return !("error" in body) && fits(body) ? (body as T) : { error: "failed" };
}

async function ask<T>(method: "GET" | "POST" | "PUT", path: string, fits: (body: Fields) => boolean, body?: object, hurry = false): Promise<Answer<T>> {
  const asked = performance.now();
  const text = body && JSON.stringify(body);
  const init: RequestInit = {
    method,
    body: text,
    // Without this, the browser follows Access to another site, and the refusal looks like a lost connection.
    redirect: "manual",
    cache: "no-store",
    keepalive: hurry && !!text && new TextEncoder().encode(text).length < KEEPALIVE_LIMIT,
    signal: AbortSignal.timeout(TIME_LIMIT),
  };
  try {
    const answer = await readAnswer<T>(await fetch(`/api/${path}`, init), fits);
    if (!("error" in (answer as object))) onGood(asked);
    return answer;
  } catch {
    return { error: "offline" };
  }
}

let onGood: (asked: number) => void = () => {};
/** Runs after each good answer, with the time of its question. The login worked then. */
export const whenGood = (run: typeof onGood): void => void (onGood = run);

/** Nobody knows whether the server did it. */
export const unclear = ({ error }: Failure) => error === "offline" || error === "failed";

/** The `save` of each action without an answer. The same action again has the same one, so the server does it once. */
const open = new Map<string, string>();

async function act(id: string, what: string, base?: number): Promise<Answer<Written>> {
  const path = `notes/${id}/${what}`;
  const name = `${path} ${base}`;
  const save = open.get(name) ?? crypto.randomUUID();
  // Without a base, the same action can mean something new later.
  if (base !== undefined) open.set(name, save);
  const go = () => ask<Written>("POST", path, isWritten(id), { save, base });
  let answer = await go();
  if (failed(answer) && unclear(answer)) answer = await go();
  if (!failed(answer) || !unclear(answer)) open.delete(name);
  return answer;
}

export const api = {
  write({ save, id, base, text }: Write, hurry: boolean) {
    const fits = isWritten(id);
    return id === null ? ask<Written>("POST", "notes", fits, { save, text }, hurry) : ask<Written>("PUT", `notes/${id}`, fits, { save, base, text }, hurry);
  },
  me: () => ask<Me>("GET", "me", ({ name }) => typeof name === "string"),
  logins: () => ask<{ logins: LoginEntry[] }>("GET", "logins", ({ logins }) => Array.isArray(logins)),
  newToken: (name: string) => ask<NewToken>("POST", "logins", ({ token }) => typeof token === "string", { name }),
  endLogin: (id: string) => ask<object>("POST", `logins/${id}/end`, isEnded),
  endSessions: () => ask<object>("POST", "logins/end", isEnded),
  signOut: () => ask<object>("POST", "sign-out", isEnded),
  list: () => ask<NoteList>("GET", "notes", isList),
  search: (words: string) => ask<Found>("POST", "search", (body) => isList(body) && typeof body.more === "boolean", { words }),
  changes: (since: number) =>
    ask<Changes>("GET", `changes/${since}`, (body) => isList(body) && Array.isArray(body.removed) && Number.isSafeInteger(body.number) && typeof body.check === "string"),
  deleted: () => ask<NoteList>("GET", "deleted", isList),
  read: (id: string) => ask<Note>("GET", `notes/${id}`, (body) => isKnown(body) && body.id === id && typeof body.text === "string"),
  remove: (id: string, base: number) => act(id, "delete", base),
  restore: (id: string) => act(id, "restore"),
  versions: (id: string) =>
    ask<{ versions: OldVersion[] }>("GET", `notes/${id}/versions`, ({ versions }) => Array.isArray(versions) && versions.every((one) => isObject(one) && isVersion(one))),
  version: (id: string, version: number) =>
    ask<OldVersion & { text: string }>("GET", `notes/${id}/versions/${version}`, (body) => body.version === version && typeof body.text === "string"),
  restoreVersion: (id: string, version: number, base: number) => act(id, `versions/${version}/restore`, base),
} satisfies Server & Record<string, unknown>;
