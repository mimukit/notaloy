import { test as base, expect, type Page } from "@playwright/test";
import { choose, deafen, Device, editor, newTitle, openAt, state } from "./app.ts";
import type { NoteList } from "../src/shared/api.ts";
import { compose } from "./note.ts";

const test = base.extend<{ device: Device }>({
  device: async ({ request, baseURL }, use) => use(new Device(request, baseURL!)),
  page: async ({ page }, use) => {
    await page.clock.install();
    await use(page);
  },
});
const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const notice = (page: Page) => page.locator("#notice");
const last = (page: Page) => page.locator(".cm-line").last();

async function comeBack(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.clock.runFor(100);
}

/** Opens another address as a link does, without a reload. */
const visit = (page: Page, name: string) => page.evaluate((name) => void (location.hash = name), name);

/** Holds the answers to the reads of a note until the returned function runs. */
async function holdReads(page: Page, id: string) {
  let held = 0;
  let open = () => {};
  const waiting = new Promise<void>((done) => (open = done));
  await page.route(`**/api/notes/${id}`, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    held++;
    await waiting;
    await route.fulfill({ response });
  });
  return { open, held: () => held };
}

/** The browser refuses to keep text. */
const refuseStore = (page: Page) =>
  page.addInitScript(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });

for (const [length, theirs] of [["shorter", "x"], ["longer", "a much longer text than the one that was here before"]] as const) {
  test(`typing goes on after a ${length} text from another device`, async ({ page, device, context }) => {
    const title = newTitle();
    const { id } = await device.create(`# ${title}\n`);
    await openAt(page, id);
    await page.keyboard.type("some words that are saved");
    await page.clock.runFor(2100);
    await expect(state(page)).toHaveText("Saved");
    await device.save(await device.read(id), `# ${title}\n${theirs}`);
    await comeBack(page);
    await expect(last(page)).toHaveText(theirs);
    await page.keyboard.type(" more ");
    await compose(await context.newCDPSession(page), ["জ", "জ্", "জ্ঞ"]);
    await page.keyboard.type("!");
    await expect(last(page)).toHaveText(`${theirs} more জ্ঞ!`);
    await page.clock.runFor(2100);
    await expect(state(page)).toHaveText("Saved");
    expect(await device.text(id)).toBe(`# ${title}\n${theirs} more জ্ঞ!`);
    expect(await device.find(title)).toHaveLength(1);
    // The text of the other device is no step of the user.
    for (let i = 0; i < 5; i++) await page.keyboard.press("ControlOrMeta+z");
    await expect(last(page)).toHaveText(theirs);
  });
}

test("a text from another device never cuts an emoji or a Bangla letter at the cursor", async ({ page, device }) => {
  const title = newTitle();
  const { id } = await device.create(`# ${title}\n😀 call Anna tomorrow`);
  await openAt(page, id);
  for (const theirs of ["😁 done", "😂 কি খবর", "😂 কী হলো"]) {
    // Into the part that the other device replaces
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
    await device.save(await device.read(id), `# ${title}\n${theirs}`);
    await comeBack(page);
    await expect(last(page)).toHaveText(theirs);
    await page.keyboard.type("new");
    await page.clock.runFor(2100);
    await expect(state(page)).toHaveText("Saved");
    const text = await device.text(id);
    expect(text.replace("new", "")).toBe(`# ${title}\n${theirs}`);
    expect(text).not.toMatch(/new\p{M}/u);
  }
});

test("a late answer never puts an old text over a saved one", async ({ page, device }) => {
  await deafen(page);
  const title = newTitle();
  const { id } = await device.create(`# ${title}\none`);
  await openAt(page, id);
  const reads = await holdReads(page, id);
  await comeBack(page);
  await expect.poll(reads.held).toBe(1);
  await page.keyboard.type(" typed");
  // The page is hidden, so its text goes out at once.
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    delete (document as { visibilityState?: unknown }).visibilityState;
  });
  await expect(state(page)).toHaveText("Saved");
  const arrived = page.waitForResponse((response) => response.request().method() === "GET" && response.url().endsWith(id));
  reads.open();
  await (await arrived).finished();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
  await expect(last(page)).toHaveText("one typed");
  await page.keyboard.type(" more");
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText("Saved");
  expect(await device.text(id)).toBe(`# ${title}\none typed more`);
  expect(await device.find(title)).toHaveLength(1);
});

test("a text from another device waits for the end of a composition", async ({ page, device, context }) => {
  const title = newTitle();
  const { id } = await device.create(`# ${title}\n`);
  await openAt(page, id);
  const ime = await context.newCDPSession(page);
  await ime.send("Input.imeSetComposition", { text: "ক্ষ", selectionStart: 3, selectionEnd: 3 });
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText("Saved");
  await device.save(await device.read(id), `# ${title}\ntheirs`);
  const arrived = page.waitForResponse((response) => response.request().method() === "GET" && response.url().endsWith(id));
  await comeBack(page);
  await (await arrived).finished();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
  await expect(last(page)).toHaveText("ক্ষ");
  await ime.send("Input.insertText", { text: "ক্ষ" });
  await page.clock.runFor(2100);
  await expect(last(page)).toHaveText("theirs");
  expect(await device.find(title)).toHaveLength(1);
});

test("two tabs with one note go on from each other's text without a copy", async ({ page, device, context }) => {
  const title = newTitle();
  const { id } = await device.create(`# ${title}\n`);
  await openAt(page, id);
  const second = await context.newPage();
  await second.clock.install();
  await openAt(second, id);
  await page.keyboard.type("one");
  await page.clock.runFor(2100);
  await expect(last(second)).toHaveText("one");
  await second.keyboard.press("ControlOrMeta+End");
  await second.keyboard.type(" two");
  await second.clock.runFor(2100);
  await expect(last(page)).toHaveText("one two");
  expect(await device.text(id)).toBe(`# ${title}\none two`);
  expect(await device.find(title)).toHaveLength(1);
});

test("a reload right after the first words makes one note", async ({ page, device }) => {
  for (const wait of [0, 5, 30, 200, 1000, 1900]) {
    const title = newTitle();
    await page.goto("/#new");
    await editor(page).focus();
    await page.keyboard.type(`# ${title}`);
    if (wait) await page.clock.runFor(wait);
    await page.reload();
    await expect.poll(async () => (await device.find(title)).length).toBe(1);
    await expect(state(page)).toHaveText(/^(Saved)?$/);
    await page.clock.runFor(3000);
    const found = await device.find(title);
    expect(await Promise.all(found.map((note) => device.text(note.id)))).toEqual([`# ${title}`]);
  }
});

test("the result of an upload stays on the page", async ({ page, context }) => {
  await page.goto("/#new");
  await editor(page).waitFor();
  await context.setOffline(true);
  await page.locator("#files").setInputFiles([
    { name: "a.md", mimeType: "text/markdown", buffer: Buffer.from("# Offline") },
    { name: "latin.md", mimeType: "text/markdown", buffer: Buffer.from([0xe9]) },
  ]);
  const result = "1 note not sent yet, and kept in this browser. “latin.md” is not a UTF-8 text file.";
  await expect(notice(page)).toHaveText(result);
  await page.evaluate(() => fetch("/api/notes").catch(() => {}));
  await expect(notice(page)).toHaveText(result);
});

test("many files do not load the list once for each file", async ({ page }) => {
  await deafen(page);
  await page.goto("/");
  await editor(page).or(page.getByPlaceholder("Search notes")).first().waitFor();
  await page.evaluate(() => {
    if (!document.querySelector<HTMLElement>("#finder")!.offsetParent) document.querySelector<HTMLElement>("#all")!.click();
  });
  await expect(page.getByPlaceholder("Search notes")).toBeVisible();
  let lists = 0;
  await page.route("**/api/notes", async (route) => {
    if (route.request().method() === "GET") lists++;
    await route.continue();
  });
  const title = newTitle("File");
  await page.locator("#files").setInputFiles(Array.from({ length: 20 }, (_, i) => ({ name: `${i}.md`, mimeType: "text/markdown", buffer: Buffer.from(`# ${title} ${i}`) })));
  await expect(notice(page)).toHaveText("20 notes uploaded.");
  await expect(page.locator("#rows a").filter({ hasText: title })).toHaveCount(20);
  await page.clock.runFor(1100);
  expect(lists).toBeLessThanOrEqual(4);
});

test("a long file name does not make the page wider", async ({ page, context }) => {
  await refuseStore(page);
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/#new");
  await editor(page).waitFor();
  const name = "x".repeat(200);
  await context.setOffline(true);
  await page.locator("#files").setInputFiles([
    { name: `${name}.md`, mimeType: "text/markdown", buffer: Buffer.from([0xe9]) },
    { name: "a.md", mimeType: "text/markdown", buffer: Buffer.from(`# ${name}`) },
  ]);
  await expect(notice(page)).toContainText(name);
  await expect(page.locator("#danger")).toContainText("xxx");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});

test("on a phone the link to sign in again is never cut off", async ({ page, device }) => {
  await refuseStore(page);
  await page.setViewportSize({ width: 320, height: 640 });
  const { id } = await device.create(`# ${newTitle()}\n`);
  await openAt(page, id);
  await page.evaluate(() => fetch("/cdn-cgi/access/logout", { redirect: "manual" }));
  await page.keyboard.type("only here");
  await page.clock.runFor(3100);
  await expect(state(page)).toHaveText("Not sent, and not kept in this browser. Leave the page open. Sign in again");
  const cut = await state(page).evaluate((line) => {
    const [box, link] = [line, line.querySelector("a")!].map((element) => element.getBoundingClientRect());
    return link!.right > box!.right || link!.bottom > box!.bottom;
  });
  expect(cut).toBe(false);
});

test("after a delete, no note opens that another device has deleted", async ({ page, device }) => {
  test.skip(test.info().project.name === "phone");
  await deafen(page);
  const mine = await device.create(`# ${newTitle("Mine")}`);
  const next = await device.create(`# ${newTitle("Next")}`);
  // Without the notes of the other tests, `next` is the first one.
  await page.route("**/api/notes", async (route) => {
    const response = await route.fetch();
    const list = (await response.json()) as NoteList;
    await route.fulfill({ response, json: { ...list, notes: list.notes.filter(({ id }) => id === mine.id || id === next.id) } });
  });
  await openAt(page, mine.id);
  await page.getByRole("button", { name: "All notes" }).click();
  await expect(page.locator(`#rows a[href="#${next.id}"]`)).toBeVisible();
  await page.keyboard.press("Escape");
  await device.remove(next);
  const opened: string[] = [];
  page.on("request", (request) => opened.push(request.url()));
  await choose(page, "Delete note");
  await expect(notice(page)).toHaveText("Deleted. It can be restored for 30 days. Undo");
  await expect(page).toHaveURL(/#new-/);
  expect(opened.filter((url) => url.endsWith(next.id))).toEqual([]);
});

test("the page never says that a text is kept when it is not", async ({ page, device, context }) => {
  await refuseStore(page);
  const title = newTitle();
  const { id } = await device.create(`# ${title}\n`);
  await openAt(page, id);
  await context.setOffline(true);
  await page.locator("#files").setInputFiles({ name: "a.md", mimeType: "text/markdown", buffer: Buffer.from("# Not kept") });
  await expect(notice(page)).toHaveText("1 note not sent, and not kept in this browser. Leave the page open.");
  await expect(page.locator("#danger")).toHaveText("“Not kept” is not sent, and not kept in this browser. Leave the page open.");
  await context.setOffline(false);
  await comeBack(page);
  await expect(page.locator("#danger")).toBeEmpty();
  // The same for a note that the user leaves
  await context.setOffline(true);
  await page.keyboard.type("only here");
  await page.getByRole("button", { name: "Menu" }).focus();
  await visit(page, "new");
  await expect(page.locator("#danger")).toHaveText(`“${title}” is not sent, and not kept in this browser. Leave the page open.`);
});

test("a store that never answers does not stop the page, and is said", async ({ page, device, context }) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => ({}) as IDBOpenDBRequest;
  });
  const { id } = await device.create(`# ${newTitle()}\n`);
  await page.goto(`/#${id}`);
  await page.waitForFunction(() => document.querySelector("#visitor")!.textContent);
  await page.clock.runFor(3100);
  await expect(notice(page)).toHaveText("This browser cannot keep unsent text. Leave the page open until a note says Saved.");
  await editor(page).focus();
  await context.setOffline(true);
  await page.keyboard.type("only here");
  await page.clock.runFor(1100);
  await expect(state(page)).toHaveText("Not sent, and not kept in this browser. Leave the page open.");
});

for (const how of ["", ", also after a reload"]) test(`Back finds a new note that was left before its save${how}`, async ({ page, device }) => {
  const title = newTitle();
  const other = await device.create(`# ${newTitle("Other")}`);
  await page.goto("/#new");
  await editor(page).focus();
  await page.keyboard.type(`# ${title}`);
  await visit(page, other.id);
  await expect(heading(page)).toContainText("Other");
  await expect.poll(async () => (await device.find(title)).length).toBe(1);
  if (how) await page.reload();
  await page.goBack();
  await expect(heading(page)).toHaveText(title);
  await expect(notice(page)).toBeEmpty();
  expect(page.url()).toContain((await device.find(title))[0]!.id);
  await page.goForward();
  await expect(heading(page)).toContainText("Other");
});

test("a reload of an empty new note gives an empty new note", async ({ page }) => {
  await page.goto("/#new");
  await editor(page).waitFor();
  await page.reload();
  await expect(editor(page)).toBeVisible();
  await expect(heading(page)).toHaveText("New note");
  await expect(notice(page)).toBeEmpty();
});

test("a save that ends while another note opens leaves the address alone", async ({ page, device }) => {
  await deafen(page);
  const one = await device.create(`# ${newTitle("One")}\n`);
  await device.save(one, "# newer\n");
  const two = await device.create(`# ${newTitle("Two")}\nof two`);
  await openAt(page, one.id);
  // A conflict changes the ID of the open note, and so its address.
  await device.save(await device.read(one.id), "# newest\n");
  const reads = await holdReads(page, two.id);
  await page.keyboard.type("x");
  await visit(page, two.id);
  await expect.poll(reads.held).toBe(1);
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText("Saved");
  expect(page.url()).toContain(two.id);
  reads.open();
  await expect(heading(page)).toContainText("Two");
  await choose(page, "History");
  await expect(page.getByRole("tabpanel")).toContainText("of two");
  expect(page.url()).toContain(two.id);
});

for (const [device, userAgent, scale] of [
  ["an iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1", true],
  ["another browser", undefined, false],
] as const) {
  test(`the text has 15 px, and only on an iPhone the page stops the zoom into fields: ${device}`, async ({ browser, baseURL }) => {
    const page = await browser.newPage({ ...test.info().project.use, baseURL, ...(userAgent && { userAgent }) });
    await page.goto("/#new");
    await editor(page).waitFor();
    await expect(page.locator(".cm-line")).toHaveCSS("font-size", "15px");
    await expect(page.getByPlaceholder("Search notes")).toHaveCSS("font-size", "15px");
    const content = await page.locator("meta[name=viewport]").getAttribute("content");
    expect(content!.includes("maximum-scale=1")).toBe(scale);
    await page.close();
  });
}

test("a restore shows its text also when the server cannot be asked again", async ({ page, device }) => {
  const title = newTitle();
  const first = await device.create(`# ${title}\nold`);
  await device.save(first, `# ${title}\nnew`);
  await openAt(page, first.id);
  await choose(page, "History");
  await page.getByRole("tab").nth(1).click();
  await expect(page.getByRole("tabpanel")).toContainText("old");
  await page.route(`**/api/notes/${first.id}`, (route) => route.abort());
  // The first answer is lost too, and the restore happened.
  let asked = 0;
  await page.route("**/restore", async (route) => {
    const response = await route.fetch();
    if (++asked === 1) await route.abort();
    else await route.fulfill({ response });
  });
  await page.getByRole("button", { name: "Restore this version" }).click();
  await expect(notice(page)).toHaveText("Restored. The text from before is in the history.");
  await expect(last(page)).toHaveText("old");
  expect(await device.text(first.id)).toBe(`# ${title}\nold`);
});

test("an action without any answer is not said to have failed", async ({ page, device }) => {
  const { id } = await device.create(`# ${newTitle()}\n`);
  await openAt(page, id);
  await page.route("**/delete", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await choose(page, "Delete note");
  await expect(notice(page)).toHaveText("No answer came, so the note may be deleted or not. Try it again.");
  await page.unroute("**/delete");
  await choose(page, "Delete note");
  await expect(notice(page)).toHaveText("Deleted. It can be restored for 30 days. Undo");
  expect((await device.read(id)).deletedAt).not.toBeNull();
});

test("typing during a delete keeps the note", async ({ page, device }) => {
  const title = newTitle();
  const { id } = await device.create(`# ${title}\n`);
  await openAt(page, id);
  let asked = false;
  let open = () => {};
  const waiting = new Promise<void>((done) => (open = done));
  await page.route("**/delete", async (route) => {
    asked = true;
    await waiting;
    await route.continue();
  });
  await choose(page, "Delete note");
  await expect.poll(() => asked).toBe(true);
  await editor(page).focus();
  await page.keyboard.type("not yet");
  open();
  await expect(notice(page)).toHaveText("Not deleted, because you changed it.");
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText("Saved");
  const note = await device.read(id);
  expect([note.deletedAt, note.text]).toEqual([null, `# ${title}\nnot yet`]);
});
