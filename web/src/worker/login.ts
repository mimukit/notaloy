import { accessLogin } from "./access";
import type { Env } from "./env";

/** Who sent a request. A device is a program with its own token, such as the Mac app. */
export interface Visitor {
  kind: "person" | "device";
  name: string;
  /** When the login ends, in milliseconds since 1970. */
  until: number;
}

/** Says who sent a request, or null when it has no valid login. */
export type Login = (request: Request) => Promise<Visitor | null>;

/** The login that this deployment has set up, or null. Without one, every request is refused. */
export function loginFor(env: Env): Login | null {
  return accessLogin(env.TEAM_DOMAIN, env.POLICY_AUD);
}
