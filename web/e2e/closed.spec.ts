import { expect, test } from "@playwright/test";

test("a copy without a login refuses everything, and has no sign-in page", async ({ page, request, baseURL }) => {
  const answer = await page.goto("/");
  expect(answer!.status()).toBe(503);
  await expect(page.locator("body")).toHaveText("This copy of Notaloy has no login yet, so it refuses every request.");
  for (const path of ["/main.js", "/api/notes", "/api/me"]) expect((await request.get(path)).status()).toBe(503);
  expect((await request.post("/", { headers: { Origin: baseURL! }, form: { password: "local test password" } })).status()).toBe(503);
});
