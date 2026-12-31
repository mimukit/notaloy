import type { Env } from "./env";

const HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=()",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

/** `nonce` lets the one style element of the editor in. */
function policy(nonce?: string): string {
  return [
    "default-src 'none'",
    // The second word allows WebAssembly, and still no `eval`.
    "script-src 'self' 'wasm-unsafe-eval'",
    `style-src 'self'${nonce ? ` 'nonce-${nonce}'` : ""}`,
    "img-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    // Text can never become HTML by accident.
    "require-trusted-types-for 'script'",
    "trusted-types 'none'",
  ].join("; ");
}

/** The policy of the sign-in page: one style element, no script, and one form that stays on this site. */
export const signInPolicy = (nonce: string) =>
  `default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;

/** Adds the headers that every answer has. */
export function secure(response: Response): Response {
  // The answer that opens a WebSocket must stay as it is.
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  // With `no-referrer`, a browser sends a form with `Origin: null`. Only the sign-in page has a form.
  const referrer = headers.get("Referrer-Policy") === "same-origin" ? "same-origin" : HEADERS["Referrer-Policy"];
  for (const [name, value] of Object.entries(HEADERS)) headers.set(name, value);
  headers.set("Referrer-Policy", referrer);
  if (!headers.has("Content-Security-Policy")) headers.set("Content-Security-Policy", policy());
  // Only `page` sets another rule, for files without anything private.
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** A file of the page. */
export async function page(request: Request, env: Env): Promise<Response> {
  const found = await env.ASSETS.fetch(request);
  const headers = new Headers(found.headers);
  if (!headers.get("Content-Type")?.startsWith("text/html")) {
    // The browser asks again each time, so that the login is checked again.
    headers.set("Cache-Control", "private, no-cache");
    return new Response(found.body, { status: found.status, headers });
  }
  const nonce = crypto.randomUUID();
  // A stored page would have an old nonce.
  headers.delete("ETag");
  headers.set("Cache-Control", "no-store");
  headers.set("Content-Security-Policy", policy(nonce));
  return new HTMLRewriter()
    .on("meta[name=style-nonce]", { element: (meta) => void meta.setAttribute("content", nonce) })
    .transform(new Response(found.body, { status: found.status, headers }));
}
