import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { mkdirSync } from "node:fs";
import { defineConfig } from "vitest/config";

// The Worker refers to the built page. These tests do not need its content.
mkdirSync("dist", { recursive: true });

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: { bindings: { TEAM_DOMAIN: "https://team.example.com", POLICY_AUD: "test-app" } },
    }),
  ],
  test: { include: ["test/**/*.test.ts"], maxWorkers: "50%" },
});
