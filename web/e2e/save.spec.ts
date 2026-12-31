import { test as base, expect } from "@playwright/test";
import { choose, deafen, Device, editor, newTitle, openAt, state } from "./app.ts";

const test = base.extend<{ device: Device }>({
  device: async ({ request, baseURL }, use) => use(new Device(request, baseURL!)),
  // The page waits 2 seconds after the last key. The tests do not: they move its clock.
  page: async ({ page }, use) => {
    await page.clock.install();
    await use(page);
  },
});

test("typed text is saved after a pause, and the line that says so never moves the note", async ({ page, device }) => {
  const { id } = await device.create(`# ${newTitle()}\none`);
  await openAt(page, id);
  await expect(state(page)).toHaveText("Saved");
  const place = await page.locator(".cm-line").first().boundingBox();
  await page.keyboard.type(" two");
  await expect(state(page)).toHaveText("Sending…");
  expect(await page.locator(".cm-line").first().boundingBox()).toEqual(place);
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText("Saved");
  expect(await page.locator(".cm-line").first().boundingBox()).toEqual(place);
  expect(await device.text(id)).toMatch(/\none two$/);
});

test("the cursor and the undo steps stay when an answer arrives", async ({ page, device }) => {
  const { id } = await device.create(`# ${newTitle()}\none`);
  await openAt(page, id);
  await page.keyboard.type(" two");
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText("Saved");
  await page.keyboard.type(" three");
  await expect(editor(page)).toContainText("one two three");
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.locator(".cm-line").last()).toHaveText("one");
});

test("text typed without a connection arrives when the connection is back", async ({ page, device, context }) => {
  const { id } = await device.create(`# ${newTitle()}\n`);
  await openAt(page, id);
  await context.setOffline(true);
  await page.keyboard.type("on the train");
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText("Not sent. The text is kept in this browser.");
  await page.keyboard.type(", in a tunnel");
  await context.setOffline(false);
  await expect(state(page)).toHaveText("Saved");
  expect(await device.text(id)).toMatch(/\non the train, in a tunnel$/);
});

test("text typed without a connection arrives also after the page was closed, for a note that is not open", async ({ page, device, context }) => {
  const title = newTitle();
  const { id } = await device.create(`# ${title}\n`);
  const other = await device.create(`# ${newTitle("Other")}`);
  await openAt(page, id);
  await context.setOffline(true);
  await page.keyboard.type("kept");
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText(/^Not sent/);
  await page.close();
  await context.setOffline(false);
  const next = await context.newPage();
  await next.goto(`/#${other.id}`);
  await expect.poll(() => device.text(id)).toMatch(/\nkept$/);
  expect(await device.find(title)).toHaveLength(1);
  // Nothing of the note stays in the browser.
  await expect.poll(() => next.evaluate(keptCount)).toBe(0);
});

const keptCount = () =>
  new Promise<number>((resolve) => {
    indexedDB.open("notaloy", 1).onsuccess = (event) => {
      const database = (event.target as IDBOpenDBRequest).result;
      database.transaction("unsent").objectStore("unsent").count().onsuccess = (counted) => {
        database.close();
        resolve((counted.target as IDBRequest<number>).result);
      };
    };
  });

test("a new note written without a connection is made once after a reload", async ({ page, device, context }) => {
  const title = newTitle();
  await page.goto("/#new");
  await editor(page).focus();
  // The request arrives, and its answer does not.
  await context.route("**/api/notes", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fetch();
    await route.abort();
  });
  await page.keyboard.type(`# ${title}`);
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText(/^Not sent/);
  await page.keyboard.press("Enter");
  await page.keyboard.type("more");
  await expect.poll(() => page.evaluate(keptCount)).toBe(1);
  await context.unroute("**/api/notes");
  await page.reload();
  await expect(state(page)).toHaveText("Saved");
  await expect(editor(page)).toContainText("more");
  const found = await device.find(title);
  expect(found).toHaveLength(1);
  expect(await device.text(found[0]!.id)).toBe(`# ${title}\nmore`);
  expect(page.url()).toContain(found[0]!.id);
});

test("text goes out when the page ends right after the last key", async ({ page, device }) => {
  const { id } = await device.create(`# ${newTitle()}\n`);
  await openAt(page, id);
  await page.keyboard.type("last words");
  await page.goto("about:blank");
  await expect.poll(() => device.text(id)).toMatch(/\nlast words$/);
});

test("another note can open while a save is on its way", async ({ page, device }) => {
  const one = await device.create(`# ${newTitle("One")}\n`);
  const two = await device.create(`# ${newTitle("Two")}\n`);
  let answer = () => {};
  const waiting = new Promise<void>((done) => (answer = done));
  await page.route(`**/api/notes/${one.id}`, async (route) => {
    if (route.request().method() === "PUT") await waiting;
    await route.continue();
  });
  await openAt(page, one.id);
  await page.keyboard.type("first");
  await page.clock.runFor(2100);
  await page.keyboard.type(" and later");
  await page.goto(`/#${two.id}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Two");
  await openAt(page, two.id);
  await page.keyboard.type("second");
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText("Saved");
  answer();
  await expect.poll(() => device.text(one.id)).toMatch(/\nfirst and later$/);
  expect(await device.text(two.id)).toMatch(/\nsecond$/);
  await expect(editor(page)).toContainText("second");
});

test("two tabs with the same note keep both texts", async ({ page, device, context }) => {
  const title = newTitle();
  const { id } = await device.create(`# ${title}\n`);
  await openAt(page, id);
  const second = await context.newPage();
  await openAt(second, id);
  await context.setOffline(true);
  await page.keyboard.type("from tab one");
  await second.keyboard.type("from tab two");
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText(/^Not sent/);
  await context.setOffline(false);
  await expect
    .poll(async () => {
      const found = await device.find(title);
      return (await Promise.all(found.map((note) => device.text(note.id)))).map((text) => text.split("\n")[1]).sort();
    })
    .toEqual(["from tab one", "from tab two"]);
});

test("a conflict leaves the user in the copy, with a link to the other version", async ({ page, device }) => {
  await deafen(page);
  const title = newTitle();
  const note = await device.create(`# ${title}\n`);
  await openAt(page, note.id);
  await device.save(note, `# ${title}\nfrom the Mac`);
  await page.keyboard.type("mine");
  await page.clock.runFor(2100);
  await expect(page.locator("#conflict")).toHaveText("This note also changed on another device. You are typing in a copy. Open the other version");
  await page.keyboard.type(", longer");
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText("Saved");
  const copy = page.url().split("#")[1]!;
  expect(copy).not.toBe(note.id);
  expect([await device.text(copy), await device.text(note.id)]).toEqual([`# ${title}\nmine, longer`, `# ${title}\nfrom the Mac`]);
  await page.getByRole("link", { name: "Open the other version" }).click();
  await expect(editor(page)).toContainText("from the Mac");
  await expect(page.locator("#conflict")).toBeEmpty();
  // The browser's Back goes to the copy, which still says what it is.
  await page.goBack();
  await expect(editor(page)).toContainText("mine, longer");
  await expect(page.locator("#conflict")).toContainText("You are typing in a copy.");
});

test("a conflict has its message also for a note that is not in the loaded list", async ({ page, device }) => {
  await deafen(page);
  const title = newTitle();
  await device.create(`# ${newTitle("Older")}`);
  // The home address loads the list, and the new note is not in it.
  await page.goto("/");
  await page.getByRole("button", { name: "New note" }).click();
  await editor(page).focus();
  await page.keyboard.type(`# ${title}\nstart`);
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText("Saved");
  const [note] = await device.find(title);
  await device.save(note!, `# ${title}\nfrom the phone`);
  await page.keyboard.type(" mine");
  await page.clock.runFor(2100);
  await expect(page.locator("#conflict")).toHaveText("This note also changed on another device. You are typing in a copy. Open the other version");
  expect(await device.find(title)).toHaveLength(2);
});

test("after an ended login the text stays, and a new login sends it", async ({ page, device }) => {
  const { id } = await device.create(`# ${newTitle()}\n`);
  await openAt(page, id);
  // From now on the server sends every request of this browser to a login page on another site.
  await page.evaluate(() => fetch("/cdn-cgi/access/logout", { redirect: "manual" }));
  await page.keyboard.type("written too late");
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText("Not sent. Sign in again. The text is kept in this browser.");
  await page.getByRole("link", { name: "Sign in again" }).click();
  await page.getByRole("link", { name: "Sign in as you@example.com" }).click();
  await expect.poll(() => device.text(id)).toMatch(/\nwritten too late$/);
});

test("the message about an ended login goes away when another tab has signed in", async ({ page, device, context }) => {
  const { id } = await device.create(`# ${newTitle()}\n`);
  await openAt(page, id);
  await page.evaluate(() => fetch("/cdn-cgi/access/logout", { redirect: "manual" }));
  await choose(page, "Download all notes");
  await expect(page.locator("#notice")).toHaveText("Your login has ended. Sign in again");
  const other = await context.newPage();
  await other.goto("/");
  await other.getByRole("link", { name: "Sign in as you@example.com" }).click();
  await expect(other.getByRole("button", { name: "Menu" })).toBeVisible();
  // The menu took the focus.
  await editor(page).focus();
  await page.keyboard.type("more");
  await expect(state(page)).toHaveText("Sending…");
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText("Saved");
  expect(await device.text(id)).toContain("more");
  await expect(page.locator("#notice")).toBeEmpty();
});

test("a browser that cannot keep text says so and warns before the page closes", async ({ page, device, context }) => {
  const { id } = await device.create(`# ${newTitle()}\n`);
  await page.addInitScript(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  await openAt(page, id);
  await context.setOffline(true);
  await page.keyboard.type("only here");
  await expect(state(page)).toHaveText("Not sent, and not kept in this browser. Leave the page open.");
  const asked = page.waitForEvent("dialog");
  void page.close({ runBeforeUnload: true });
  const dialog = await asked;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await context.setOffline(false);
  await expect(state(page)).toHaveText("Saved");
  expect(await device.text(id)).toMatch(/\nonly here$/);
});

test("a change from another device shows when the user comes back, and never over unsent text", async ({ page, device, context }) => {
  await deafen(page);
  const title = newTitle();
  let note = await device.create(`# ${title}\n`);
  await openAt(page, note.id);
  note = await device.save(note, `# ${title}\nfrom elsewhere`);
  const comeBack = async () => {
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.clock.runFor(100);
  };
  await comeBack();
  await expect(editor(page)).toContainText("from elsewhere");
  await context.setOffline(true);
  await page.keyboard.type("mine ");
  await device.save(note, `# ${title}\nlater`);
  await comeBack();
  await expect(editor(page)).toContainText("mine");
  await expect(editor(page)).not.toContainText("later");
});
