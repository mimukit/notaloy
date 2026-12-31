// Runs the Worker on this machine with a login that works in a browser. Only for development and tests.
//
//   node e2e/local.ts [--port 8787] [--state DIR] [--fresh] [--built] [--login access|password|none]
//
// With `--login password` there is only the Worker with its built-in login, and the password is `local test password`.
// With `none` it has no login, so it refuses everything. Otherwise there are three servers, all on 127.0.0.1 only:
//   port      what a browser opens. It adds a signed Access token to each request, as Cloudflare does
//   port + 1  the Worker itself, where a request without a token is refused
//   port + 2  the public key of the test, in the place of Cloudflare's
// `/cdn-cgi/access/logout` ends the login of one browser. After that every request goes to a login page on port + 2,
// which is another site, as with Access.
// The Worker has no development mode. It checks these tokens in the same way as real ones.
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, request } from "node:http";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "8787" },
    state: { type: "string", default: ".wrangler/state" },
    /** Start without the notes of the last run. */
    fresh: { type: "boolean", default: false },
    /** Use the page that is in dist/ already. Otherwise build it, and again after each change. */
    built: { type: "boolean", default: false },
    login: { type: "string", default: "access" },
  },
});
const LOGINS: Record<string, string[]> = { access: [], password: ["--var=APP_PASSWORD:local test password"], none: [] };
if (!LOGINS[values.login]) throw new Error("--login must be access, password or none");
const withAccess = values.login === "access";
const port = Number(values.port);
const host = "127.0.0.1";
const team = `http://${host}:${port + 2}`;
const audience = "local-test";

const workerPort = withAccess ? port + 1 : port;

const { privateKey, publicKey } = await generateKeyPair("RS256");
const key = { ...(await exportJWK(publicKey)), kid: "local", alg: "RS256", use: "sig" };
const keys = createServer((asked, answer) => {
  if (asked.url === "/login") {
    answer.setHeader("Content-Type", "text/html").end(`<a href="http://localhost:${port}/local/sign-in">Sign in as you@example.com</a>`);
    return;
  }
  answer.setHeader("Content-Type", "application/json").end(JSON.stringify({ keys: [key] }));
});

async function signedIn(headers: IncomingHttpHeaders): Promise<IncomingHttpHeaders> {
  const token = await new SignJWT({ email: "you@example.com", type: "app" })
    .setProtectedHeader({ alg: "RS256", kid: "local" })
    .setIssuer(team)
    .setAudience(audience)
    .setSubject("local")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);
  return { ...headers, "cf-access-jwt-assertion": token };
}

const LOGIN = "local-login=ended";
const proxy = createServer(async (from, to) => {
  const { method, url: path } = from;
  if (path === "/cdn-cgi/access/logout") return to.writeHead(302, { "Set-Cookie": `${LOGIN}; Path=/`, Location: "/" }).end();
  if (path === "/local/sign-in") return to.writeHead(302, { "Set-Cookie": `${LOGIN}; Path=/; Max-Age=0`, Location: "/" }).end();
  if (from.headers.cookie?.includes(LOGIN)) return to.writeHead(302, { Location: `${team}/login` }).end();
  const onward = request({ host, port: workerPort, method, path, headers: await signedIn(from.headers) }, (answer) => {
    to.writeHead(answer.statusCode!, answer.headers);
    answer.pipe(to);
  });
  onward.on("error", () => (to.headersSent ? to.destroy() : to.writeHead(502).end("The Worker does not answer yet.")));
  from.pipe(onward);
});
proxy.on("upgrade", async (from, socket, head) => {
  const onward = request({ host, port: workerPort, path: from.url, headers: await signedIn(from.headers) });
  const lines = (status: string, raw: string[]) =>
    `HTTP/1.1 ${status}\r\n${raw.map((part, i) => part + (i % 2 ? "\r\n" : ": ")).join("")}\r\n`;
  onward.on("upgrade", (answer, other, first) => {
    socket.write(lines("101 Switching Protocols", answer.rawHeaders));
    socket.write(first);
    other.write(head);
    socket.pipe(other).pipe(socket);
    socket.on("error", () => other.destroy());
    other.on("error", () => socket.destroy());
  });
  onward.on("response", (answer) => {
    socket.end(lines(`${answer.statusCode} Refused`, ["Connection", "close"]));
    answer.resume();
  });
  onward.on("error", () => socket.destroy());
  onward.end();
});

const env = { ...process.env, WRANGLER_HIDE_BANNER: "true" };
const run = (command: string, args: string[]) => spawn(command, args, { stdio: "inherit", env });
const children: ChildProcess[] = [];
const stop = (code: number) => {
  for (const child of children) child.kill();
  process.exit(code);
};
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));

if (values.fresh) {
  // Only a folder that this tool made itself
  if (!/^\.wrangler\/[\w-]+$/.test(values.state)) throw new Error("--fresh needs a --state folder directly in .wrangler/");
  rmSync(values.state, { recursive: true, force: true });
}
if (!values.built) {
  const build = run("node", ["build.ts", "--watch"]);
  build.on("exit", (code) => stop(code ?? 1));
  children.push(build);
}
// `wrangler dev` needs the folder dist/.
while (!existsSync("dist/main.js")) await new Promise((done) => setTimeout(done, 50));
const worker = run("node_modules/.bin/wrangler", [
  "dev",
  `--ip=${host}`,
  `--port=${workerPort}`,
  "--inspector-port=0",
  `--persist-to=${values.state}`,
  ...(withAccess ? [`--var=TEAM_DOMAIN:${team}`, `--var=POLICY_AUD:${audience}`] : LOGINS[values.login]!),
  "--show-interactive-dev-session=false",
  "--log-level=warn",
]);
children.push(worker);
worker.on("exit", (code) => stop(code ?? 1));
if (withAccess) {
  keys.listen(port + 2, host);
  proxy.listen(port, host, () => console.log(`Open http://localhost:${port}. You are signed in as you@example.com.`));
} else console.log(`Open http://localhost:${port} when the Worker is ready.`);
