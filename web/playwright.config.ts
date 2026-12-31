import { defineConfig, devices } from "@playwright/test";
import { availableParallelism } from "node:os";

const port = 8797;
/** The same Worker with its built-in login, and without any login. */
const passwordPort = 8807;
const closedPort = 8817;
const server = (port: number, login: string) => ({
  command: `node e2e/local.ts --built --port ${port} --state .wrangler/e2e-${login} --fresh --login ${login}`,
  port,
  gracefulShutdown: { signal: "SIGTERM" as const, timeout: 5000 },
});
const ownServer = ["**/password.spec.ts", "**/closed.spec.ts"];

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  workers: Math.max(1, Math.floor(availableParallelism() / 2)),
  reporter: "line",
  use: { baseURL: `http://localhost:${port}` },
  projects: [
    { name: "desktop", testIgnore: ownServer, use: devices["Desktop Chrome"] },
    // CodeMirror reads the browser's name here and uses EditContext, as it does on a real Android phone.
    { name: "phone", testIgnore: ownServer, use: devices["Pixel 7"] },
    // One after the other, because "sign out everywhere" also ends the sessions of the other tests.
    { name: "password", testMatch: "password.spec.ts", fullyParallel: false, use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${passwordPort}` } },
    { name: "closed", testMatch: "closed.spec.ts", use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${closedPort}` } },
  ],
  webServer: [server(port, "access"), server(passwordPort, "password"), server(closedPort, "none")],
});
