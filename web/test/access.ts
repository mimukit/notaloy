// Stands in for Cloudflare Access: signs tokens, and answers the request for its public key.
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { vi } from "vitest";

export const TEAM = "https://team.example.com";
export const AUDIENCE = "test-app";
export const PERSON = { email: "you@example.com" };
export const DEVICE = { common_name: "0123.access", sub: "" };

const ours = await generateKeyPair("RS256");
/** Not a key of the team. */
export const stranger = await generateKeyPair("RS256");

/** Every request that leaves the Worker. */
export const outgoing = vi.fn(async (_input: unknown) =>
  Response.json({ keys: [{ ...(await exportJWK(ours.publicKey)), kid: "test", alg: "RS256", use: "sig" }] }),
);
vi.stubGlobal("fetch", outgoing);

interface Changes {
  key?: CryptoKey;
  issuer?: string;
  audience?: string;
  /** Seconds from now, or null for a token without an end. */
  expires?: number | null;
}

export function token(claims: JWTPayload = PERSON, { key = ours.privateKey, issuer = TEAM, audience = AUDIENCE, expires = 60 }: Changes = {}) {
  const now = Math.floor(Date.now() / 1000);
  const jwt = new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "test" }).setIssuer(issuer).setAudience(audience).setIssuedAt(now - 3600);
  if (expires !== null) jwt.setExpirationTime(now + expires);
  return jwt.sign(key);
}
