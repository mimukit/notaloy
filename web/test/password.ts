import { env } from "cloudflare:workers";
import type { Env } from "../src/worker/env";
import { ask, HOME } from "./ask";

export const PASSWORD = "four plain test words";
export const withPassword = (password: string | undefined = PASSWORD): Env => ({ ...env, TEAM_DOMAIN: undefined, POLICY_AUD: undefined, APP_PASSWORD: password });
const bindings = withPassword();

type Asked = RequestInit & { cookie?: string; token?: string; address?: string; env?: Env };

/** Sends a request to a Worker with the built-in login, from its own page unless `Origin` says something else. */
export function visit(path: string, { cookie, token, address = "192.0.2.1", env = bindings, ...init }: Asked = {}) {
  const headers = new Headers({ "CF-Connecting-IP": address, ...(token ? { Authorization: `Bearer ${token}` } : { Origin: HOME }) });
  if (cookie) headers.set("Cookie", cookie);
  for (const [name, value] of new Headers(init.headers)) headers.set(name, value);
  return ask(path, { ...init, headers }, env);
}

export const send = (password: string, more: Asked = {}) => visit("/", { method: "POST", body: new URLSearchParams({ username: "notaloy", password }), ...more });

/** Signs a browser in and gives its cookie. */
export async function signIn(more: Asked & { password?: string } = {}): Promise<string> {
  const answer = await send(more.password ?? PASSWORD, more);
  if (answer.status !== 303) throw new Error(`not signed in: ${answer.status}`);
  return answer.headers.get("Set-Cookie")!.split(";")[0]!;
}
export const status = async (path: string, more?: Asked) => (await visit(path, more)).status;
export const post = (path: string, body: object, more: Asked) => visit(path, { method: "POST", body: JSON.stringify(body), ...more });
