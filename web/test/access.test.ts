import { SignJWT, UnsecuredJWT } from "jose";
import { beforeEach, expect, test } from "vitest";
import { accessLogin } from "../src/worker/access";
import { AUDIENCE, DEVICE, outgoing, PERSON, stranger, TEAM, token } from "./access";

const login = accessLogin(TEAM, AUDIENCE)!;
const visitor = (jwt: string, check = login) =>
  check(new Request("https://notes.example.com/", { headers: { "Cf-Access-Jwt-Assertion": jwt } }));

beforeEach(() => void outgoing.mockClear());

test("a person and a service token are let in", async () => {
  const until = (Math.floor(Date.now() / 1000) + 60) * 1000;
  const person = await visitor(await token(PERSON));
  expect(person).toEqual({ kind: "person", name: "you@example.com", until: expect.any(Number) });
  expect(Math.abs(person!.until - until)).toBeLessThanOrEqual(1000);
  expect(await visitor(await token(DEVICE))).toMatchObject({ kind: "device", name: "0123.access" });
});

test("a token without a name is refused", async () => {
  expect(await visitor(await token({}))).toBeNull();
});

test("a wrong signature is refused", async () => {
  expect(await visitor(await token(PERSON, { key: stranger.privateKey }))).toBeNull();
  const [head, , signature] = (await token(DEVICE)).split(".");
  const other = (await token(PERSON)).split(".")[1];
  expect(await visitor(`${head}.${other}.${signature}`)).toBeNull();
});

test("a wrong audience is refused", async () => {
  expect(await visitor(await token(PERSON, { audience: "another-app" }))).toBeNull();
});

test("a wrong issuer is refused", async () => {
  expect(await visitor(await token(PERSON, { issuer: "https://other.example.com" }))).toBeNull();
});

test("an expired token, and one without an end, are refused", async () => {
  expect(await visitor(await token(PERSON, { expires: -1 }))).toBeNull();
  expect(await visitor(await token(PERSON, { expires: null }))).toBeNull();
});

test("only RS256 is accepted", async () => {
  const claims = () => ({ ...PERSON, iss: TEAM, aud: AUDIENCE, exp: Math.floor(Date.now() / 1000) + 60 });
  expect(await visitor(new UnsecuredJWT(claims()).encode())).toBeNull();
  const secret = new TextEncoder().encode("a secret that is long enough for it");
  expect(await visitor(await new SignJWT(claims()).setProtectedHeader({ alg: "HS256", kid: "test" }).sign(secret))).toBeNull();
});

test("a missing or damaged token is refused", async () => {
  expect(await login(new Request("https://notes.example.com/"))).toBeNull();
  expect(await visitor("not a token")).toBeNull();
});

test("the keys of the team are fetched once", async () => {
  const team = "https://once.example.com";
  const check = accessLogin(team, AUDIENCE)!;
  await visitor(await token(PERSON, { issuer: team }), check);
  // A new check for each request, as in the Worker
  await visitor(await token(PERSON, { issuer: team }), accessLogin(team, AUDIENCE)!);
  expect(outgoing).toHaveBeenCalledTimes(1);
  expect(String(outgoing.mock.calls[0]![0])).toBe("https://once.example.com/cdn-cgi/access/certs");
});

test("a login is refused when the keys cannot be fetched", async () => {
  const team = "https://down.example.com";
  outgoing.mockRejectedValueOnce(new Error("no network"));
  expect(await visitor(await token(PERSON, { issuer: team }), accessLogin(team, AUDIENCE)!)).toBeNull();
});

test("there is no login without both values, or with an address that is not safe", () => {
  expect(accessLogin(undefined, AUDIENCE)).toBeNull();
  expect(accessLogin("", AUDIENCE)).toBeNull();
  expect(accessLogin(TEAM, undefined)).toBeNull();
  expect(accessLogin(TEAM, " ")).toBeNull();
  expect(accessLogin("team.example.com", AUDIENCE)).toBeNull();
  expect(accessLogin("http://team.example.com", AUDIENCE)).toBeNull();
  expect(accessLogin("http://localhost.example.com", AUDIENCE)).toBeNull();
  expect(accessLogin("http://127.0.0.1:8789", AUDIENCE)).not.toBeNull();
});
