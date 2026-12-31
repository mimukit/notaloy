import { type Browser, devices, expect, type Page, test as base } from "@playwright/test";
import { choose, deafen, Device, editor, newTitle, openAt, openList, state } from "./app.ts";
import { compose } from "./note.ts";

const test = base.extend<{ device: Device }>({
  device: async ({ request, baseURL }, use) => use(new Device(request, baseURL!)),
  page: async ({ page }, use) => {
    await page.clock.install();
    await use(page);
  },
});
const isPhone = () => test.info().project.name === "phone";
const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const last = (page: Page) => page.locator(".cm-line").last();
const line = (page: Page) => page.locator("#conflict");
const row = (page: Page, title: string) => page.locator("#rows a").filter({ hasText: title });

/** Another device, which shares nothing with the first one but the server. */
async function another(browser: Browser, baseURL: string, name: "Desktop Chrome" | "Pixel 7") {
  const page = await browser.newPage({ ...devices[name], baseURL });
  await page.clock.install();
  return page;
}

/** Counts all WebSockets, those that got their first answer, and those that are not closed. */
function connections(page: Page) {
  const count = { all: 0, open: 0, now: 0 };
  page.on("websocket", (socket) => {
    count.all++;
    count.now++;
    socket.once("framereceived", () => count.open++);
    socket.on("close", () => count.now--);
  });
  return count;
}

test("a phone and a desktop show each other's changes without a reload", async ({ browser, baseURL, device }) => {
  const title = newTitle();
  const { id } = await device.create(`# ${title}\n`);
  const phone = await another(browser, baseURL!, "Pixel 7");
  const desktop = await another(browser, baseURL!, "Desktop Chrome");
  await openAt(phone, id);
  await openAt(desktop, id);
  await phone.keyboard.type("from the phone");
  await phone.clock.runFor(2100);
  await expect(last(desktop)).toHaveText("from the phone");
  await desktop.keyboard.press("ControlOrMeta+End");
  await desktop.keyboard.type(", from the desktop");
  await desktop.clock.runFor(2100);
  await expect(last(phone)).toHaveText("from the phone, from the desktop");
  await expect(state(phone)).toHaveText("Saved");
  expect(await device.text(id)).toBe(`# ${title}\nfrom the phone, from the desktop`);
  expect(await device.find(title)).toHaveLength(1);
  await phone.close();
  await desktop.close();
});

test("an open list shows new, changed and deleted notes", async ({ page, device }) => {
  await page.goto("/");
  if (!isPhone()) await openList(page);
  const [one, two] = [newTitle("One"), newTitle("Two")];
  const note = await device.create(`# ${one}`);
  await expect(row(page, one)).toBeVisible();
  const next = await device.save(note, `# ${two}`);
  await expect(row(page, two)).toBeVisible();
  await expect(row(page, one)).toHaveCount(0);
  await device.remove(next);
  await expect(row(page, two)).toHaveCount(0);
});

test("a live change keeps the cursor in its place", async ({ page, device }) => {
  const title = newTitle();
  const note = await device.create(`# ${title}\nabove\nmiddle\nbelow`);
  await openAt(page, note.id);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Home");
  const next = await device.save(note, `# ${title}\nabove, and longer\nmiddle\nbelow`);
  await expect(editor(page)).toContainText("and longer");
  await device.save(next, `# ${title}\nabove, and longer\nmiddle\nbelow, too`);
  await expect(editor(page)).toContainText("below, too");
  await page.keyboard.type("X");
  await expect(page.locator(".cm-line").nth(2)).toHaveText("Xmiddle");
});

test("a live change never replaces unsent text", async ({ page, device }) => {
  const title = newTitle();
  const note = await device.create(`# ${title}\n`);
  await openAt(page, note.id);
  await expect(state(page)).toHaveText("Saved");
  await page.keyboard.type("mine");
  const read = page.waitForResponse((response) => response.request().method() === "GET" && response.url().endsWith(note.id));
  await device.save(note, `# ${title}\ntheirs`);
  await (await read).finished();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
  await expect(last(page)).toHaveText("mine");
  await page.clock.runFor(2100);
  await expect(line(page)).toContainText("You are typing in a copy.");
  await expect(last(page)).toHaveText("mine");
  const found = await device.find(title);
  expect((await Promise.all(found.map(({ id }) => device.text(id)))).sort()).toEqual([`# ${title}\nmine`, `# ${title}\ntheirs`]);
});

test("a live change waits for the end of a composition", async ({ page, device, context }) => {
  const title = newTitle();
  const { id } = await device.create(`# ${title}\n`);
  await openAt(page, id);
  const ime = await context.newCDPSession(page);
  await ime.send("Input.imeSetComposition", { text: "ক্ষ", selectionStart: 3, selectionEnd: 3 });
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText("Saved");
  const read = page.waitForResponse((response) => response.request().method() === "GET" && response.url().endsWith(id));
  await device.save(await device.read(id), `# ${title}\ntheirs `);
  await (await read).finished();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
  await expect(last(page)).toHaveText("ক্ষ");
  await ime.send("Input.insertText", { text: "ক্ষ" });
  await page.clock.runFor(2100);
  await expect(last(page)).toHaveText("theirs ");
  await page.keyboard.press("ControlOrMeta+End");
  await compose(ime, ["জ", "জ্", "জ্ঞ"]);
  await expect(last(page)).toHaveText("theirs জ্ঞ");
});

test("a live change leaves an old version on the screen, and a restore does not take the unseen text", async ({ page, device }) => {
  const title = newTitle();
  let note = await device.create(`# ${title}\nold`);
  note = await device.save(note, `# ${title}\nnow`);
  await openAt(page, note.id);
  await choose(page, "History");
  await page.getByRole("tab").nth(1).click();
  const old = page.getByRole("tabpanel");
  await expect(old).toContainText("old");
  await device.save(note, `# ${title}\nnewer`);
  await expect(page.locator("#notice")).toHaveText("This note changed on another device. Open its history again to see the newer text.");
  await expect(old).toContainText("old");
  await expect(page.getByRole("tab").nth(1)).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Restore this version" }).click();
  await expect(page.locator("#notice")).toHaveText("The version was not restored. It changed on another device.");
  expect(await device.text(note.id)).toBe(`# ${title}\nnewer`);
  await page.getByRole("button", { name: "Back" }).click();
  await expect(last(page)).toHaveText("newer");
});

test("the history says when another device deletes the note, and a restore brings it back", async ({ page, device }) => {
  const title = newTitle();
  let note = await device.create(`# ${title}\nold`);
  note = await device.save(note, `# ${title}\nnow`);
  await openAt(page, note.id);
  await choose(page, "History");
  await page.getByRole("tab").nth(1).click();
  await expect(page.getByRole("tabpanel")).toContainText("old");
  await device.remove(note);
  await expect(page.locator("#notice")).toHaveText("This note was deleted on another device. Restoring a version brings it back.");
  await page.getByRole("button", { name: "Restore this version" }).click();
  await expect(last(page)).toHaveText("old");
  await expect(state(page)).toHaveText("Saved");
  expect((await device.read(note.id)).deletedAt).toBeNull();
});

test("an open note that another device deletes says so, and comes back with Restore or a change", async ({ page, device }) => {
  const title = newTitle();
  const note = await device.create(`# ${title}\nwords`);
  await openAt(page, note.id);
  const gone = "This note is deleted. A change brings it back. Restore";
  await device.remove(note);
  await expect(line(page)).toHaveText(gone);
  await expect(state(page)).toHaveText("Deleted");
  await expect(last(page)).toHaveText("words");
  await line(page).getByRole("button", { name: "Restore" }).click();
  await expect(line(page)).toBeEmpty();
  await expect(state(page)).toHaveText("Saved");
  await device.remove(await device.read(note.id));
  await expect(line(page)).toHaveText(gone);
  await editor(page).focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" again");
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText("Saved");
  await expect(line(page)).toBeEmpty();
  expect(await device.read(note.id)).toMatchObject({ deletedAt: null, text: `# ${title}\nwords again` });
});

test("a page without a connection catches up when it is back", async ({ page, device, context }) => {
  const title = newTitle();
  let note = await device.create(`# ${title}\n`);
  const count = connections(page);
  await openAt(page, note.id);
  await expect.poll(() => count.open).toBe(1);
  await context.setOffline(true);
  // Chromium sometimes holds back the goodbye of the WebSocket now, so `count.now` says nothing here.
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  note = await device.save(note, `# ${title}\nmissed`);
  await page.clock.runFor(60_000);
  // No tries while the device knows that it is offline
  expect(count.all).toBe(1);
  await expect(last(page)).not.toHaveText("missed");
  await context.setOffline(false);
  await expect(last(page)).toHaveText("missed");
  await expect.poll(() => count.open).toBe(2);
  await device.save(note, `# ${title}\nheard`);
  await expect(last(page)).toHaveText("heard");
});

test("a page connects again by itself after the server ended the connection", async ({ page, device }) => {
  const title = newTitle();
  let note = await device.create(`# ${title}\n`);
  let tries = 0;
  let end = () => {};
  await page.routeWebSocket("**/api/live", (socket) => {
    tries++;
    const server = socket.connectToServer();
    end = () => {
      void server.close();
      void socket.close({ code: 4001 });
    };
  });
  await openAt(page, note.id);
  note = await device.save(note, `# ${title}\none`);
  await expect(last(page)).toHaveText("one");
  end();
  note = await device.save(note, `# ${title}\ntwo`);
  await expect.poll(async () => (await page.clock.runFor(1000), tries)).toBe(2);
  await expect(last(page)).toHaveText("two");
  await device.save(note, `# ${title}\nthree`);
  await expect(last(page)).toHaveText("three");
});

test("a page that is hidden for a minute closes its connection, and connects again when it is shown", async ({ page, device }) => {
  const title = newTitle();
  const note = await device.create(`# ${title}\n`);
  const count = connections(page);
  await openAt(page, note.id);
  await expect.poll(() => count.open).toBe(1);
  const look = (value: string) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "visibilityState", { value, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, value);
  await look("hidden");
  await page.clock.runFor(61_000);
  await expect.poll(() => count.now).toBe(0);
  await device.save(note, `# ${title}\nmeanwhile`);
  await look("visible");
  await expect(last(page)).toHaveText("meanwhile");
  await expect.poll(() => count.open).toBe(2);
});

/** The server forgets a note, as after an emergency restore to a time before it. */
async function lose(page: Page, id: string) {
  await page.route(`**/api/notes/${id}`, (route) => route.fulfill({ status: 404, json: { error: "not-found", message: "" } }));
}

test("a text that the server lost becomes a new note, with its own address", async ({ page, device }) => {
  await deafen(page);
  const title = newTitle();
  const { id } = await device.create(`# ${title}\n`);
  const other = await device.create(`# ${newTitle("Other")}`);
  const go = (name: string) => page.evaluate((name) => void (location.hash = name), name);
  await openAt(page, id);
  await go(other.id);
  await expect(heading(page)).toContainText("Other");
  await go(id);
  await expect(heading(page)).toContainText(title);
  await editor(page).focus();
  await page.keyboard.press("ControlOrMeta+End");
  await lose(page, id);
  await page.keyboard.type("still here");
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText("Saved");
  const [made] = (await device.find(title)).filter((note) => note.id !== id);
  expect(await device.text(made!.id)).toBe(`# ${title}\nstill here`);
  await expect.poll(() => page.url()).toContain(made!.id);
  // The browser's Back finds it too, also from the old address.
  await page.goBack();
  await expect(heading(page)).toContainText("Other");
  await page.goBack();
  await expect(last(page)).toHaveText("still here");
  expect(page.url()).toContain(made!.id);
  await expect(page.locator("#notice")).toBeEmpty();
});

test("a saved text that the server lost goes out again without a key", async ({ page, device }) => {
  await deafen(page);
  const title = newTitle();
  const { id } = await device.create(`# ${title}\nwords`);
  await openAt(page, id);
  await expect(state(page)).toHaveText("Saved");
  await lose(page, id);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.clock.runFor(100);
  await expect.poll(async () => (await device.find(title)).length).toBe(2);
  await expect(state(page)).toHaveText("Saved");
  await expect.poll(() => page.url()).not.toContain(id);
});
