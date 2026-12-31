import { api, isWebSocket } from "./api";
import type { Env } from "./env";
import { isOpen, loginFor, type Visitor } from "./login";
import { page, secure } from "./responses";

export { Notebook } from "./notebook";

/**
 * Another site can make a browser send a request here with the user's login. Such a request names that site in `Origin`.
 * A device sends no `Origin`, and no browser holds its token. `visitor` is null for a sign-in.
 */
function fromElsewhere(request: Request, url: URL, visitor: Visitor | null): boolean {
  const reads = request.method === "GET" || request.method === "HEAD";
  if (reads && !isWebSocket(request)) return false;
  const origin = request.headers.get("Origin");
  return origin === null ? visitor?.kind !== "device" : origin !== url.origin;
}

const refusal = (text: string, status = 403) => new Response(text, { status });
const ELSEWHERE = "This request came from another site.";

async function answer(request: Request, env: Env): Promise<Response> {
  const login = loginFor(env);
  if (typeof login === "string") return refusal(login, 503);
  const url = new URL(request.url);
  const { door } = login;
  if (door && isOpen(url)) return Response.redirect(url.href.replace("http:", "https:"), 308);
  if (door && url.pathname === "/" && request.method === "POST") {
    return fromElsewhere(request, url, null) ? refusal(ELSEWHERE) : door.signIn(request);
  }
  const visitor = await login.visitor(request);
  if (!visitor) return door && url.pathname === "/" && request.method === "GET" ? door.page() : refusal("Sign in first.");
  if (fromElsewhere(request, url, visitor)) return refusal(ELSEWHERE);
  return url.pathname.startsWith("/api/") ? api(request, url, env, visitor) : page(request, env);
}

export default {
  async fetch(request, env) {
    try {
      return secure(await answer(request, env));
    } catch (error) {
      // The object cannot start, for example after the daily limit of the free plan. Its message is not for a log or a visitor.
      console.error("A request failed:", error instanceof Error ? error.name : "unknown");
      return secure(refusal("Something went wrong. Try again later.", 500));
    }
  },
} satisfies ExportedHandler<Env>;
