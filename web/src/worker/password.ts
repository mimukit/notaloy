// The built-in login: one password, a cookie for each browser, and tokens for programs. It is for a deployment without
// Cloudflare Access. logins.ts stores what it needs. Never log a password, a cookie, a token or an address.
import { readBytes } from "./body";
import type { Env } from "./env";
import type { Login } from "./login";
import { signInPolicy } from "./responses";

/** NIST SP 800-63B-4 asks for 15 characters when a password is the only thing that protects a login. */
export const MIN_PASSWORD = 15;
const MAX_FORM = 10_000;

const COOKIE = "__Host-session";
const MONTH = 30 * 24 * 60 * 60;
// `Lax` and not `Strict`, so that a link from another program opens the app. No GET request changes anything.
const RULES = "Path=/; Secure; HttpOnly; SameSite=Lax";
export const END_COOKIE = `${COOKIE}=; ${RULES}; Max-Age=0`;

const encoder = new TextEncoder();

/** Two keyboards can write one letter in two ways, and a copied password often has a space or a line break at its end. */
const plain = (password: string) => password.normalize("NFC").trim();

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** 256 random bits, for a cookie or a token. */
export const newKey = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

/** In front of each token, so that programs that look for leaked secrets can know it. */
export const TOKEN_START = "notaloy_";
const KEY = "[\\w-]{43}";

/**
 * What the server stores of a cookie or a token. The password is part of it, so with a new password no old cookie and
 * no old token fits any more, also when an emergency restore brings its row back.
 */
export async function hashOf(key: string, password: string): Promise<string> {
  const secret = await crypto.subtle.importKey("raw", encoder.encode(plain(password)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64url(new Uint8Array(await crypto.subtle.sign("HMAC", secret, encoder.encode(key))));
}

/** Compares keyed hashes in constant time, so the time says nothing about the password or its length. */
async function isSame(sent: string, password: string): Promise<boolean> {
  const key = (await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"])) as CryptoKey;
  return crypto.subtle.verify("HMAC", key, await crypto.subtle.sign("HMAC", key, encoder.encode(plain(password))), encoder.encode(plain(sent)));
}

/** Who sends the passwords. One person can have 2^64 addresses of IPv6, which all begin with the same four groups. */
export function senderOf(request: Request): string {
  const address = request.headers.get("CF-Connecting-IP")?.trim().toLowerCase().slice(0, 50);
  if (!address) return "unknown";
  if (!address.includes(":") || address.includes(".")) return address.replace(/^.*:/, "");
  // `::` stands for as many zeros as are missing.
  const [start = [], end = []] = address.split("::").map((part) => part.split(":").filter(Boolean));
  const groups = [...start, ...Array<string>(Math.max(0, 8 - start.length - end.length)).fill("0"), ...end];
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":");
}

const BROWSERS = [[/Edg/, "Edge"], [/OPR/, "Opera"], [/Firefox|FxiOS/, "Firefox"], [/Chrome|CriOS/, "Chrome"], [/Safari/, "Safari"]] as const;
const SYSTEMS = [[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Mac OS/, "Mac"], [/Windows/, "Windows"], [/CrOS/, "ChromeOS"], [/Linux/, "Linux"]] as const;

/** Such as `Chrome on Android`, so that the owner knows the session of a lost phone. */
export function browserName(agent: string): string {
  const find = (names: readonly (readonly [RegExp, string])[]) => names.find(([pattern]) => pattern.test(agent))?.[1];
  return `${find(BROWSERS) ?? "Browser"} on ${find(SYSTEMS) ?? "an unknown system"}`;
}

/** It holds nothing of the app but its name, and works without scripts. The form goes to the address of the page, so the note after `#` stays. */
function signInPage(problem = "", status = 200, headers: Record<string, string> = {}): Response {
  const nonce = crypto.randomUUID();
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Notaloy</title>
    <style nonce="${nonce}">
      :root {
        color-scheme: light dark;
        font: 15px/23px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
        color: light-dark(#242426, #e8e8ea);
        background: light-dark(#fbfaf8, #212226);
      }
      body { box-sizing: border-box; max-width: 360px; margin: 0 auto; padding: 22vh 20px 20px; }
      h1 { margin: 0 0 20px; font-size: 20px; line-height: 28px; color: light-dark(#111113, #ffffff); }
      input, button { box-sizing: border-box; width: 100%; height: 44px; border-radius: 7px; font: inherit; font-size: 16px; }
      input { margin: 4px 0 12px; padding: 0 12px; border: 1px solid light-dark(#6b6b70, #8a8b91); color: inherit; background: none; }
      button { border: 0; font-weight: 600; color: light-dark(#ffffff, #212226); background: light-dark(#4f7f12, #a3d14b); }
      :focus-visible { outline: 2px solid light-dark(#4f7f12, #a3d14b); outline-offset: 2px; }
      p { margin: 0 0 12px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Notaloy</h1>
      <form method="post">
        <input name="username" value="notaloy" autocomplete="username" readonly hidden />
        ${problem && `<p id="problem" role="alert">${problem}</p>`}
        <label for="password">Password</label>
        <input id="password" name="password" type="password" autocomplete="current-password" required autofocus${problem && ' aria-invalid="true" aria-describedby="problem"'} />
        <button>Sign in</button>
      </form>
    </main>
  </body>
</html>
`;
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": signInPolicy(nonce), "Referrer-Policy": "same-origin", ...headers },
  });
}

function inWords(time: number): string {
  const minutes = Math.ceil(time / 60_000);
  if (time <= 60_000) return `${Math.ceil(time / 1000)} seconds`;
  return `${minutes} minutes`;
}

export interface PasswordLogin {
  visitor: Login;
  page: () => Response;
  /** Answers the form of the page. Its `Origin` is checked before. */
  signIn: (request: Request) => Promise<Response>;
}

/** The built-in login, or the reason why it cannot be used. The reason never holds the password. */
export function passwordLogin(env: Env): PasswordLogin | string {
  const password = plain(env.APP_PASSWORD ?? "");
  if (!password) return "This copy of Notaloy has no login yet, so it refuses every request.";
  if ([...password].length < MIN_PASSWORD) {
    return `APP_PASSWORD is too short, so this copy of Notaloy refuses every request. Use at least ${MIN_PASSWORD} characters.`;
  }
  const notebook = env.NOTEBOOK.getByName("notebook");
  return {
    async visitor(request) {
      const bearer = request.headers.get("Authorization");
      const cookie = request.headers.get("Cookie") ?? "";
      const kind = bearer === null ? "person" : "device";
      // Something with another form cannot be right, so it does not reach the object.
      const key = bearer === null ? new RegExp(`(?:^|; )${COOKIE}=(${KEY})(?:;|$)`).exec(cookie)?.[1] : new RegExp(`^Bearer (${TOKEN_START}${KEY})$`, "i").exec(bearer)?.[1];
      return key ? notebook.visitor(await hashOf(key, password), kind) : null;
    },
    page: () => signInPage(),
    async signIn(request) {
      const bytes = await readBytes(request, MAX_FORM);
      if ("error" in bytes) return signInPage("This password is too long.", 413);
      const sent = new URLSearchParams(new TextDecoder().decode(bytes)).get("password") ?? "";
      const key = newKey();
      const right = await isSame(sent, password);
      const wait = await notebook.signIn(right ? password : null, senderOf(request), await hashOf(key, password), browserName(request.headers.get("User-Agent") ?? ""));
      if (wait) return signInPage(`Too many wrong passwords. Try again in ${inWords(wait)}.`, 429, { "Retry-After": String(Math.ceil(wait / 1000)) });
      if (!right) return signInPage("This password is wrong.", 403);
      return new Response(null, { status: 303, headers: { Location: "/", "Set-Cookie": `${COOKIE}=${key}; ${RULES}; Max-Age=${MONTH}` } });
    },
  };
}
