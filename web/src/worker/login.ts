import { accessLogin, LOOPBACK } from "./access";
import type { Env } from "./env";
import { type PasswordLogin, passwordLogin } from "./password";

/** Who sent a request. A device is a program with its own token, such as the Mac app. */
export interface Visitor {
  kind: "person" | "device";
  name: string;
  /** When the login ends, in milliseconds since 1970. */
  until: number;
  /** The ID of a person's session, only with the built-in login. */
  session?: string;
  /** What the server stores of the cookie or token, only with the built-in login. */
  hash?: string;
}

/** Says who sent a request, or null when it has no valid login. */
export type Login = (request: Request) => Promise<Visitor | null>;

/**
 * The login that this deployment has set up, or the reason why it has none. Then every request is refused.
 * One value of Access is enough to choose Access. So a password that somebody forgot opens nothing beside it, also when
 * the settings of Access are not complete.
 */
export function loginFor(env: Env): { visitor: Login; door?: PasswordLogin } | string {
  if (env.TEAM_DOMAIN?.trim() || env.POLICY_AUD?.trim()) {
    const visitor = accessLogin(env.TEAM_DOMAIN, env.POLICY_AUD);
    return visitor ? { visitor } : "The settings of Cloudflare Access are missing or wrong, so this copy of Notaloy refuses every request.";
  }
  const door = passwordLogin(env);
  return typeof door === "string" ? door : { visitor: door.visitor, door };
}

/** Whether somebody on the way could read this request. */
export const isOpen = (url: URL) => url.protocol === "http:" && !LOOPBACK.includes(url.hostname);
