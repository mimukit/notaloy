import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Login } from "./login";

export const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

/** The origin of the team's address, or null when nobody should trust keys from there. */
function teamOrigin(address: string | undefined): string | null {
  const url = URL.parse(address?.trim() ?? "");
  if (!url) return null;
  // Tests serve their own keys on this machine. On Cloudflare a loopback address reaches nothing, so it opens nothing.
  const local = url.protocol === "http:" && LOOPBACK.includes(url.hostname);
  return url.protocol === "https:" || local ? url.origin : null;
}

// Kept between requests, so that not every request fetches the keys. jose fetches them again when they are
// 10 minutes old, or when a token names an unknown key, but then at most every 30 seconds.
const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function keysOf(team: string) {
  let keys = keySets.get(team);
  if (!keys) {
    keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", team));
    keySets.set(team, keys);
  }
  return keys;
}

/** Cloudflare Access signs a token for each request that passes its rule. Null when a value is missing or wrong. */
export function accessLogin(teamDomain: string | undefined, policyAud: string | undefined): Login | null {
  const issuer = teamOrigin(teamDomain);
  const audience = policyAud?.trim();
  if (!issuer || !audience) return null;
  return async (request) => {
    const token = request.headers.get("Cf-Access-Jwt-Assertion");
    if (!token) return null;
    try {
      const { payload } = await jwtVerify(token, keysOf(issuer), {
        algorithms: ["RS256"],
        issuer,
        audience,
        requiredClaims: ["exp"],
      });
      const until = payload.exp! * 1000;
      if (typeof payload.email === "string" && payload.email) return { kind: "person", name: payload.email, until };
      // A service token has no email address. Its client ID is the common name.
      if (typeof payload.common_name === "string" && payload.common_name) return { kind: "device", name: payload.common_name, until };
      return null;
    } catch {
      // A bad token, or keys that cannot be fetched. Never log the token.
      return null;
    }
  };
}
