import { api, isWebSocket } from "./api";
import type { Env } from "./env";
import { loginFor, type Visitor } from "./login";
import { page, secure } from "./responses";

export { Notebook } from "./notebook";

/**
 * Another site can make a browser send a request here with the user's login. Such a request names that site in `Origin`.
 * A device sends no `Origin`, and no browser holds its token.
 */
function fromElsewhere(request: Request, url: URL, visitor: Visitor): boolean {
  const reads = request.method === "GET" || request.method === "HEAD";
  if (reads && !isWebSocket(request)) return false;
  const origin = request.headers.get("Origin");
  return origin === null ? visitor.kind !== "device" : origin !== url.origin;
}

async function answer(request: Request, env: Env): Promise<Response> {
  const login = loginFor(env);
  if (!login) return new Response("This copy of Notaloy has no login yet, so it refuses every request.", { status: 503 });
  const visitor = await login(request);
  if (!visitor) return new Response("Sign in first.", { status: 403 });
  const url = new URL(request.url);
  if (fromElsewhere(request, url, visitor)) return new Response("This request came from another site.", { status: 403 });
  return url.pathname.startsWith("/api/") ? api(request, url, env, visitor) : page(request, env);
}

export default {
  async fetch(request, env) {
    return secure(await answer(request, env));
  },
} satisfies ExportedHandler<Env>;
