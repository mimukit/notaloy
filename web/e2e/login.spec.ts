import { expect, test } from "@playwright/test";
import { request } from "node:http";

// The Worker itself, without the local login in front of it
const direct = "http://127.0.0.1:8798";

test("without a login no page, file or API answer leaves the Worker", async ({ request }) => {
  for (const path of ["/", "/index.html", "/main.js", "/editor.js", "/style.css", "/markdown.wasm", "/api/me", "/nothing"]) {
    const answer = await request.get(direct + path);
    expect([path, answer.status(), await answer.text()]).toEqual([path, 403, "Sign in first."]);
  }
});

test("without a login no WebSocket opens", async () => {
  const headers = { Connection: "Upgrade", Upgrade: "websocket", Origin: direct, "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "MDEyMzQ1Njc4OWFiY2RlZg==" };
  const status = await new Promise((resolve, reject) => {
    const asked = request(`${direct}/api/live`, { headers });
    asked.on("response", (answer) => resolve(answer.statusCode));
    asked.on("upgrade", (_, socket) => resolve(socket.destroy() && "open"));
    asked.on("error", reject);
    asked.end();
  });
  expect(status).toBe(403);
});

test("the page says who is signed in, and breaks no rule of its security policy", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await expect(page.getByText("you@example.com")).toBeVisible();
  expect(problems).toEqual([]);
});

test("a WebSocket opens with a login", async ({ page }) => {
  await page.goto("/");
  const first = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const socket = new WebSocket("/api/live");
        socket.onmessage = (event) => resolve(event.data);
        socket.onerror = () => reject(new Error("refused"));
      }),
  );
  expect(first).toBe('{"type":"hello"}');
});

test("another site cannot open a WebSocket with the user's login", async ({ page, baseURL }) => {
  // The same server under another name is another site for the browser.
  await page.goto("/");
  await page.route("http://other.localhost/", (route) => route.fulfill({ contentType: "text/html", body: "<p>Other</p>" }));
  await page.goto("http://other.localhost/");
  const result = await page.evaluate(
    (address) =>
      new Promise((resolve) => {
        const socket = new WebSocket(address);
        socket.onopen = () => resolve("open");
        socket.onerror = () => resolve("refused");
      }),
    `${baseURL!.replace("http", "ws")}/api/live`,
  );
  expect(result).toBe("refused");
});
