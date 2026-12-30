import { defineConfig, devices } from "@playwright/test";
import { availableParallelism } from "node:os";

const port = 8797;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  workers: Math.max(1, Math.floor(availableParallelism() / 2)),
  reporter: "line",
  use: { baseURL: `http://localhost:${port}` },
  projects: [
    { name: "desktop", use: devices["Desktop Chrome"] },
    // CodeMirror reads the browser's name here and uses EditContext, as it does on a real Android phone.
    { name: "phone", use: devices["Pixel 7"] },
  ],
  webServer: {
    command: `node e2e/local.ts --built --port ${port} --state .wrangler/e2e --fresh`,
    url: `http://localhost:${port}/api/me`,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
  },
});
