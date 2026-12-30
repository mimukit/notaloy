import { env } from "cloudflare:workers";
import worker from "../src/worker/index";
import { type DEVICE, type PERSON, token } from "./access";

export const HOME = "https://notes.example.com";

/** Sends a request to the Worker, signed in when `as` is there. */
export async function ask(path: string, { as, ...init }: RequestInit & { as?: typeof PERSON | typeof DEVICE } = {}, bindings = env) {
  const headers = new Headers(init.headers);
  if (as) headers.set("Cf-Access-Jwt-Assertion", await token(as));
  return worker.fetch(new Request(HOME + path, { ...init, headers }) as Parameters<typeof worker.fetch>[0], bindings);
}
