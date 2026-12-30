// Asks the server. Every answer that is not from the app itself, such as the login page of Access, means something here.
import type { Note, NoteList, OldVersion, Problem, Written } from "../shared/api.ts";
import type { Failure, Server, Write } from "./outbox.ts";

/** A normal page load. Without a valid login it goes through the login page first. */
export const SIGN_IN = "/";
export const SIGN_OUT = "/cdn-cgi/access/logout";

const TIME_LIMIT = 60_000;
/** A browser refuses a larger body for a request that may outlive its page. */
const KEEPALIVE_LIMIT = 60_000;

export type Answer<T> = T | Failure;
export const failed = <T extends object>(answer: Answer<T>): answer is Failure => "error" in answer;

/** What an answer means. An ended login shows as a redirect to another site, as a refusal, or as a page of HTML. */
export async function readAnswer<T>(response: Response): Promise<Answer<T>> {
  const { type, status } = response;
  if (type === "opaqueredirect" || type === "opaque" || (status >= 300 && status < 400) || status === 401 || status === 403) return { error: "signed-out" };
  if (!response.headers.get("Content-Type")?.startsWith("application/json")) return { error: response.ok ? "signed-out" : "failed" };
  const body = (await response.json()) as T & { error?: Problem };
  return response.ok ? body : { error: body.error ?? "failed" };
}

async function ask<T>(method: "GET" | "POST" | "PUT", path: string, body?: object, hurry = false): Promise<Answer<T>> {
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
    return await readAnswer<T>(await fetch(`/api/${path}`, init));
  } catch {
    return { error: "offline" };
  }
}

const act = (path: string, base?: number) => ask<Written>("POST", `notes/${path}`, { save: crypto.randomUUID(), base });

export const api = {
  write({ save, id, base, text }: Write, hurry: boolean) {
    return id === null ? ask<Written>("POST", "notes", { save, text }, hurry) : ask<Written>("PUT", `notes/${id}`, { save, base, text }, hurry);
  },
  me: () => ask<{ name: string }>("GET", "me"),
  list: () => ask<NoteList>("GET", "notes"),
  deleted: () => ask<NoteList>("GET", "deleted"),
  read: (id: string) => ask<Note>("GET", `notes/${id}`),
  remove: (id: string, base: number) => act(`${id}/delete`, base),
  restore: (id: string) => act(`${id}/restore`),
  versions: (id: string) => ask<{ versions: OldVersion[] }>("GET", `notes/${id}/versions`),
  version: (id: string, version: number) => ask<OldVersion & { text: string }>("GET", `notes/${id}/versions/${version}`),
  restoreVersion: (id: string, version: number, base: number) => act(`${id}/versions/${version}/restore`, base),
} satisfies Server & Record<string, unknown>;
