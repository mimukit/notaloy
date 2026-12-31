import { type Browser, expect, type Page, test } from "@playwright/test";
import { choose, Device, editor, newTitle, openAt, state } from "./app.ts";

const PASSWORD = "local test password";
const field = (page: Page) => page.getByLabel("Password");
const notice = (page: Page) => page.locator("#notice");
const row = (page: Page, name: string) => page.locator("#logins li").filter({ hasText: name });

/** A browser of its own, with its own address, so that no test uses up the attempts of another. */
async function visitor(browser: Browser, baseURL: string, options: Parameters<Browser["newContext"]>[0] = {}) {
  // Random, because a new worker of Playwright would start to count again.
  const address = `10.${[...crypto.getRandomValues(new Uint8Array(3))].join(".")}`;
  const context = await browser.newContext({ baseURL, extraHTTPHeaders: { "CF-Connecting-IP": address }, ...options });
  return context.newPage();
}

async function signIn(page: Page, address = "/") {
  await page.goto(address);
  await field(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Menu" }).waitFor();
}

test("the sign-in page works without scripts, breaks no rule of its policy, and comes back to the same note", async ({ browser, baseURL }) => {
  const page = await visitor(browser, baseURL!, { javaScriptEnabled: false });
  const problems: string[] = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  await page.goto("/#deleted");
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveAttribute("autocomplete", "current-password");
  await expect(page.getByRole("button")).toHaveCSS("background-color", "rgb(79, 127, 18)");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveCSS("background-color", "rgb(33, 34, 38)");
  await field(page).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator("#panel")).toBeAttached();
  expect(page.url()).toBe(`${baseURL}/#deleted`);
  expect(problems).toEqual([]);
  await page.context().close();
});

test("a wrong password says so, and after 5 of them the address must wait", async ({ browser, baseURL }) => {
  const page = await visitor(browser, baseURL!);
  await page.goto("/");
  for (let i = 0; i < 5; i++) {
    await field(page).fill(`wrong ${i}`);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert")).toHaveText("This password is wrong.");
    await expect(field(page)).toHaveAccessibleDescription("This password is wrong.");
    await expect(field(page)).toHaveValue("");
  }
  await field(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("Too many wrong passwords. Try again in 3 minutes.");
  expect(await page.context().cookies()).toEqual([]);
  const other = await visitor(browser, baseURL!);
  await signIn(other);
  await other.context().close();
  await page.context().close();
});

test("an ended session keeps unsent text, says so at once, and a new sign-in sends the text", async ({ browser, baseURL }) => {
  const page = await visitor(browser, baseURL!);
  await signIn(page);
  const device = new Device(page.request, baseURL!);
  const title = newTitle();
  const { id } = await device.create(`# ${title}\n`);
  const connected = page.waitForEvent("websocket").then((socket) => socket.waitForEvent("framereceived"));
  await page.reload();
  await connected;
  await openAt(page, id);
  // Another browser ends every session, as after a lost phone.
  const other = await visitor(browser, baseURL!);
  await signIn(other);
  await other.request.post("/api/logins/end", { headers: { Origin: baseURL! } });
  await expect(notice(page)).toHaveText("Your login has ended. Sign in again");
  await editor(page).focus();
  await page.keyboard.type("not sent yet");
  await expect(state(page)).toHaveText("Not sent. Sign in again. The text is kept in this browser.", { timeout: 10_000 });
  await state(page).getByRole("link").click();
  await field(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await page.request.get(`/api/notes/${id}`)).ok() && (await device.text(id))).toBe(`# ${title}\nnot sent yet`);
  await page.context().close();
  await other.context().close();
});

test("sign out ends this session, and sign out everywhere ends the others", async ({ browser, baseURL }) => {
  const [mac, phone] = [await visitor(browser, baseURL!), await visitor(browser, baseURL!, { userAgent: "Mozilla/5.0 (Linux; Android 16) Chrome/150 Mobile" })];
  await signIn(mac);
  await signIn(phone);
  await choose(phone, "Sign out");
  await expect(field(phone)).toBeVisible();
  expect(await phone.context().cookies()).toEqual([]);
  expect((await mac.request.get("/api/me")).status()).toBe(200);
  await signIn(phone);
  await choose(mac, "Sign-ins and tokens");
  await expect(row(mac, "This browser")).toHaveCount(1);
  await expect(row(mac, "Chrome on Android")).toHaveCount(1);
  await expect(mac.getByRole("button", { name: "Sign out everywhere" })).toHaveAccessibleDescription("Tokens are not ended. After a lost phone, revoke each token that you do not know.");
  await mac.getByRole("button", { name: "Sign out everywhere" }).click();
  await expect(field(mac)).toBeVisible();
  await expect(notice(phone)).toHaveText("Your login has ended. Sign in again");
  expect((await phone.request.get("/api/notes")).status()).toBe(403);
  await mac.context().close();
  await phone.context().close();
});

for (const [name, viewport] of [["desktop", { width: 1280, height: 720 }], ["phone", { width: 360, height: 640 }]] as const) {
  test(`a token is made, used, listed and revoked on a ${name}`, async ({ browser, baseURL, playwright }) => {
    const page = await visitor(browser, baseURL!, { viewport });
    await signIn(page);
    await choose(page, "Sign-ins and tokens");
    await expect(page.locator("#tokens")).toHaveText("No tokens yet.");
    // As with a long list: the token is shown only once, so it must not be below the visible part.
    await page.setViewportSize({ ...viewport, height: 380 });
    await page.getByLabel("Name of the token").fill("Mac app");
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("New token")).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(viewport);
    await expect(page.locator("#logins-status")).toHaveText("Copy the token now. It is not shown again.");
    const token = await page.getByLabel("New token").inputValue();
    await expect(row(page, "Mac app")).toContainText("not used since");
    expect(await page.locator("#logins").evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth)).toBe(true);

    const program = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
    const made = await program.post("/api/notes", { data: { save: crypto.randomUUID(), text: `# ${newTitle("From a program")}` } });
    expect(made.status()).toBe(200);
    expect((await program.get("/api/logins")).status()).toBe(404);

    await page.getByRole("button", { name: "Close" }).click();
    await choose(page, "Sign-ins and tokens");
    await expect(page.getByLabel("New token")).toBeHidden();
    expect(await page.locator("body").evaluate((body, token) => body.outerHTML.includes(token) || [...body.querySelectorAll("input")].some(({ value }) => value === token), token)).toBe(false);
    await page.getByRole("button", { name: "Revoke Mac app" }).click();
    await expect(page.locator("#logins-status")).toHaveText("The token was revoked.");
    expect((await program.get("/api/me")).status()).toBe(403);
    await program.dispose();
    await page.context().close();
  });
}

test("a link from another site opens the app without a new sign-in, and a form there changes nothing", async ({ browser, baseURL }) => {
  const page = await visitor(browser, baseURL!);
  await signIn(page);
  await page.route("http://other.example/", (route) =>
    route.fulfill({ contentType: "text/html", body: `<a href="${baseURL}/#deleted">Notes</a><form method="post" action="${baseURL}/api/sign-out"><button>Win</button></form>` }),
  );
  await page.goto("http://other.example/");
  await page.getByRole("button", { name: "Win" }).click();
  await expect(page.locator("body")).toHaveText("Sign in first.");
  await page.goto("http://other.example/");
  await page.getByRole("link").click();
  await expect(page.getByRole("button", { name: "Menu" })).toBeVisible();
  await page.context().close();
});

test("the menu of Cloudflare Access has no tokens", async ({ browser }) => {
  const page = await browser.newPage({ baseURL: "http://localhost:8797" });
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await expect(page.getByText("you@example.com")).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Sign-ins and tokens" })).toBeHidden();
  await page.close();
});
