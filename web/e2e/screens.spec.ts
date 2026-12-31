import { test as base, devices, expect, type Page } from "@playwright/test";
import { unzipSync } from "fflate";
import { readFileSync } from "node:fs";
import { choose, deafen, Device, editor, newTitle, openAt, openList, state } from "./app.ts";

const test = base.extend<{ device: Device }>({
  device: async ({ request, baseURL }, use) => use(new Device(request, baseURL!)),
  page: async ({ page }, use) => {
    await page.clock.install();
    await use(page);
  },
});
const isPhone = () => test.info().project.name === "phone";
const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const row = (page: Page, title: string) => page.locator("#rows").getByRole("link", { name: title });

test("a note made on a phone opens on a desktop", async ({ browser, baseURL }) => {
  const title = newTitle();
  const phone = await browser.newPage({ ...devices["Pixel 7"], baseURL });
  await phone.goto("/");
  await expect(heading(phone)).toHaveText("Notes");
  await phone.getByRole("button", { name: "New note" }).click();
  await expect(editor(phone)).toBeFocused();
  await phone.keyboard.type(`# ${title}`);
  await expect(heading(phone)).toHaveText(title);
  await openList(phone);
  await expect(row(phone, title)).toBeVisible();
  const desktop = await browser.newPage({ ...devices["Desktop Chrome"], baseURL });
  await desktop.goto("/");
  await openList(desktop);
  await row(desktop, title).click();
  await expect(heading(desktop)).toHaveText(title);
  await expect(editor(desktop)).toBeFocused();
  await phone.close();
  await desktop.close();
});

test("Back goes from a note to the list on a phone, and from the history to the note", async ({ page, device }) => {
  const title = newTitle();
  await device.create(`# ${title}`);
  await page.goto("/");
  if (isPhone()) {
    await row(page, title).click();
    await expect(heading(page)).toHaveText(title);
    await page.goBack();
    await expect(heading(page)).toHaveText("Notes");
    await page.goForward();
  } else {
    await openList(page);
    await row(page, title).click();
  }
  await expect(heading(page)).toHaveText(title);
  await choose(page, "History");
  await expect(heading(page)).toHaveText("History of this note");
  await page.getByRole("button", { name: "Back" }).click();
  await expect(heading(page)).toHaveText(title);
});

test("the panel works with the keyboard alone", async ({ page, device }) => {
  test.skip(isPhone());
  const word = newTitle("Panel").split(" ")[1]!;
  for (const name of ["one", "two", "three"]) await device.create(`# ${name} ${word}\nকিতাব ${name}`);
  await page.goto("/");
  await expect(editor(page)).toBeFocused();
  await page.getByRole("button", { name: "All notes" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByPlaceholder("Search notes")).toBeFocused();
  await page.keyboard.type(`${word.toUpperCase()} কিতাব`);
  await expect(page.locator("#rows a strong")).toHaveText([`three ${word}`, `two ${word}`, `one ${word}`]);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(row(page, `two ${word}`)).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByRole("button", { name: "Recently deleted" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText(`one ${word}`);
  await expect(page.getByRole("dialog")).toBeHidden();
  await openList(page);
  await page.keyboard.type("no such words");
  await expect(page.getByText("No note has these words.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(editor(page)).toBeFocused();
});

test("a deleted note is in its list for 30 days and can be restored", async ({ page, device }) => {
  const title = newTitle();
  const { id } = await device.create(`# ${title}\n`);
  await openAt(page, id);
  // The last words before the delete are in the note too.
  await page.keyboard.type("last words");
  await choose(page, "Delete note");
  await expect(page.locator("#notice")).toHaveText("Deleted. It can be restored for 30 days. Undo");
  expect((await device.read(id)).deletedAt).not.toBeNull();
  if (!isPhone()) await openList(page);
  await expect(row(page, title)).toHaveCount(0);
  await page.getByRole("button", { name: "Recently deleted" }).click();
  await expect(page.locator("#rows .row").filter({ hasText: title })).toContainText(/Deleted today \d\d:\d\d/);
  await expect(page.getByText("Notes stay here for 30 days.")).toBeVisible();
  await page.getByRole("button", { name: `Restore ${title}` }).click();
  await expect(heading(page)).toHaveText(title);
  await expect(editor(page)).toContainText("last words");
  expect((await device.read(id)).deletedAt).toBeNull();
  await choose(page, "Delete note");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(heading(page)).toHaveText(title);
  expect((await device.read(id)).deletedAt).toBeNull();
});

test("a delete does not take a newer text of another device", async ({ page, device }) => {
  await deafen(page);
  const title = newTitle();
  const note = await device.create(`# ${title}\n`);
  await openAt(page, note.id);
  await device.save(note, `# ${title}\nnewer`);
  await choose(page, "Delete note");
  await expect(page.locator("#notice")).toHaveText("The note was not deleted. It changed on another device.");
  await expect(editor(page)).toContainText("newer");
  expect((await device.read(note.id)).deletedAt).toBeNull();
});

test("50 versions can be reached, read and restored", async ({ page, device }) => {
  const title = newTitle();
  let note = await device.create(`# ${title}\noldest`);
  const first = note.version;
  note = await device.save(note, `# ${title}\nnow`);
  for (let i = 0; i < 25; i++) {
    note = await device.restoreVersion(note, first);
    note = await device.restoreVersion(note, (await versionBefore(device, note.id)).version);
  }
  await openAt(page, note.id);
  await choose(page, "History");
  const tabs = page.getByRole("tab");
  await expect(tabs).toHaveCount(51);
  await expect(tabs.first()).toHaveText("Now");
  await expect(tabs.first()).toBeFocused();
  await expect(page.getByRole("button", { name: "Restore this version" })).toBeHidden();
  await page.keyboard.press("End");
  await expect(tabs.last()).toBeInViewport({ ratio: 0.95 });
  await expect(tabs.last()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(tabs.nth(49)).toBeFocused();
  const old = page.getByRole("tabpanel");
  await expect(page.getByRole("button", { name: "Restore this version" })).toBeEnabled();
  await expect(old).toContainText(/oldest|now/);
  await expect(old.locator("[contenteditable=true]")).toHaveCount(0);
  const wanted = (await old.innerText()).includes("oldest") ? "oldest" : "now";
  await page.getByRole("button", { name: "Restore this version" }).click();
  await expect(page.locator("#notice")).toHaveText("Restored. The text from before is in the history.");
  await expect(heading(page)).toHaveText(title);
  expect(await device.text(note.id)).toBe(`# ${title}\n${wanted}`);
  // The next change builds on the restored text and makes no copy.
  await page.keyboard.press("ControlOrMeta+End");
  await editor(page).focus();
  await page.keyboard.type("!");
  await page.clock.runFor(2100);
  await expect(state(page)).toHaveText("Saved");
  expect(await device.find(title)).toHaveLength(1);
});

/** The newest version in the history of a note. */
async function versionBefore(device: Device, id: string): Promise<{ version: number }> {
  return (await (await device.request.get(`/api/notes/${id}/versions`)).json()).versions[0];
}

test("files come up byte for byte, and come down in the zip", async ({ page, device }) => {
  const title = newTitle("Upload");
  const good = Buffer.from(`\uFEFF---\r\ntags: x\r\n---\r\n# ${title}\r\n\tজ্ঞ 🙂\n\n`);
  await page.goto("/");
  const chooser = page.waitForEvent("filechooser");
  await choose(page, "Upload notes");
  await (await chooser).setFiles([
    { name: "good.md", mimeType: "text/markdown", buffer: good },
    { name: "second.md", mimeType: "text/markdown", buffer: Buffer.from(`# ${title} two`) },
    { name: "latin.md", mimeType: "text/markdown", buffer: Buffer.from([0x63, 0x61, 0x66, 0xe9]) },
    { name: "large.md", mimeType: "text/markdown", buffer: Buffer.alloc(1_000_001, "a") },
    { name: "empty.md", mimeType: "text/markdown", buffer: Buffer.alloc(0) },
  ]);
  await expect(page.locator("#notice")).toHaveText(
    "2 notes uploaded. “latin.md” is not a UTF-8 text file. “large.md” is larger than 1 MB. “empty.md” is empty.",
  );
  const [first] = (await device.find(title)).filter((note) => note.title === title);
  expect(Buffer.from(await device.text(first!.id)).equals(good)).toBe(true);
  const coming = page.waitForEvent("download");
  await choose(page, "Download all notes");
  const zip = unzipSync(readFileSync(await (await coming).path()));
  const name = Object.keys(zip).find((name) => name === `${title.toLowerCase().replace(" ", "-")}.md`);
  expect(Buffer.from(zip[name!]!).equals(good)).toBe(true);
});

test("an upload without a connection is kept and sent later", async ({ page, device, context }) => {
  const title = newTitle("Upload");
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Menu" })).toBeVisible();
  await context.setOffline(true);
  const chooser = page.waitForEvent("filechooser");
  await choose(page, "Upload notes");
  await (await chooser).setFiles({ name: "a.md", mimeType: "text/markdown", buffer: Buffer.from(`# ${title}`) });
  await expect(page.locator("#notice")).toHaveText(/1 note not sent yet, and kept in this browser\.|There is no connection/);
  await context.setOffline(false);
  await expect.poll(async () => (await device.find(title)).length).toBe(1);
});

test("signing out needs all text on the server", async ({ page, device, context }) => {
  const { id } = await device.create(`# ${newTitle()}\n`);
  await openAt(page, id);
  await context.setOffline(true);
  await page.keyboard.type("unsent");
  await choose(page, "Sign out");
  await expect(page.locator("#notice")).toHaveText("You are still signed in, because some text is not sent yet.");
  await context.setOffline(false);
  await expect(state(page)).toHaveText("Saved");
  await choose(page, "Sign out");
  await expect(page.getByRole("link", { name: "Sign in as you@example.com" })).toBeVisible();
  expect(await device.text(id)).toMatch(/\nunsent$/);
});

test("a wrong address says so and goes on", async ({ page }) => {
  await page.goto("/#00000000-0000-4000-8000-000000000000");
  await expect(page.locator("#notice")).toHaveText("This note does not exist any more.");
});

test("a note cannot put anything but text on the page", async ({ page, device }) => {
  const { id } = await device.create(`# <img src=x onerror=alert(1)> ${newTitle()}\n<script>alert(1)</script>`);
  const outside: string[] = [];
  page.on("request", (request) => new URL(request.url()).host !== "localhost:8797" && outside.push(request.url()));
  page.on("dialog", () => outside.push("a dialog"));
  await openAt(page, id);
  await openList(page);
  await expect(page.locator("#rows a").filter({ hasText: "<img src=x onerror=alert(1)>" }).first()).toBeVisible();
  // CodeMirror has empty images of its own beside hidden marks.
  expect(await page.locator("img[src], main script").count()).toBe(0);
  expect(outside).toEqual([]);
});

test("the cursor stays above the keyboard of a phone", async ({ page, device }) => {
  test.skip(!isPhone());
  const { id } = await device.create(`# ${newTitle()}\n${"line\n".repeat(60)}end`);
  await openAt(page, id);
  const last = page.locator(".cm-line").last();
  await expect(last).toBeInViewport();
  // The keyboard takes the lower half.
  await page.setViewportSize({ width: 412, height: 400 });
  await expect(last).toBeInViewport({ ratio: 1 });
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the ${colorScheme} screens have enough contrast, large targets and no sideways scroll`, async ({ page, device }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    if (isPhone()) await page.setViewportSize({ width: 360, height: 640 });
    const title = newTitle("A rather long title that does not fit in one line of a phone");
    let note = await device.create(`# ${title}\n- [x] done\n[link](https://example.com)`);
    note = await device.save(note, `# ${title}\n- [x] done\n> quote \`code\``);
    const gone = await device.create(`# ${newTitle("Gone")}`);
    await device.remove(gone);
    const check = async (where: string) => expect({ where, ...(await page.evaluate(audit, isPhone())) }).toEqual({ where, faint: [], small: [], wide: false });
    await openAt(page, note.id);
    await check("note");
    await page.getByRole("button", { name: "Menu" }).click();
    await check("menu");
    await page.keyboard.press("Escape");
    await openList(page);
    await expect(row(page, title)).toBeVisible();
    await check("list");
    await page.getByRole("button", { name: "Recently deleted" }).click();
    await expect(page.locator("#rows").getByRole("button").first()).toBeVisible();
    await check("deleted");
    await page.goto(`/#${note.id}/history`);
    await page.reload();
    await page.getByRole("tab").nth(1).click();
    await expect(page.getByRole("button", { name: "Restore this version" })).toBeVisible();
    await check("history");
  });
}

/** Looks at every visible text and button. Runs in the page. */
function audit(phone: boolean) {
  const numbers = (color: string) => color.match(/[\d.]+/g)!.map(Number);
  const light = (color: string) => {
    const [r, g, b] = numbers(color).map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const behind = (element: Element): string => {
    for (let at: Element | null = element; at; at = at.parentElement) {
      for (const color of [getComputedStyle(at, "::before").backgroundColor, getComputedStyle(at).backgroundColor])
        if (numbers(color)[3] !== 0 && !at.matches(".nt-quote")) return color;
    }
    return getComputedStyle(document.documentElement).backgroundColor;
  };
  const seen = (element: Element) => element.checkVisibility({ visibilityProperty: true }) && element.id !== "alarm";
  const faint = [];
  for (const element of document.querySelectorAll("body *")) {
    if (!seen(element) || ![...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim())) continue;
    const [a, b] = [light(getComputedStyle(element).color), light(behind(element))];
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    if (ratio < 4.5) faint.push(`${element.textContent} ${ratio.toFixed(2)}`);
  }
  const small = [];
  if (phone)
    for (const element of document.querySelectorAll("button, a, input")) {
      const { width, height } = element.getBoundingClientRect();
      if (seen(element) && (width < 44 || height < 44)) small.push(`${element.textContent || element.ariaLabel} ${width} x ${height}`);
    }
  return { faint, small, wide: document.documentElement.scrollWidth > innerWidth };
}

test("a slow version cannot be restored before its text is there", async ({ page, device }) => {
  const title = newTitle();
  let note = await device.create(`# ${title}\nold`);
  const first = note.version;
  note = await device.save(note, `# ${title}\nnew`);
  let answer = () => {};
  const waiting = new Promise<void>((done) => (answer = done));
  await page.route(`**/versions/${first}`, async (route) => {
    await waiting;
    await route.continue();
  });
  await openAt(page, note.id);
  await choose(page, "History");
  await page.getByRole("tab").nth(1).click();
  const restore = page.getByRole("button", { name: "Restore this version" });
  await expect(restore).toBeDisabled();
  // A slow answer does not replace what the user chose later.
  await page.getByRole("tab").first().click();
  const arrived = page.waitForResponse(`**/versions/${first}`);
  answer();
  await (await arrived).finished();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
  await expect(page.getByRole("tabpanel")).toContainText("new");
  await page.getByRole("tab").nth(1).click();
  await expect(restore).toBeEnabled();
  await expect(page.getByRole("tabpanel")).toContainText("old");
});

test("the buttons of the header wait until the page listens to them", async ({ page }) => {
  let go = () => {};
  const waiting = new Promise<void>((done) => (go = done));
  await page.route("**/markdown.wasm", async (route) => {
    await waiting;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "commit" });
  const header = page.locator("header");
  await expect(header).toHaveAttribute("inert");
  // Nothing happens, as when a user is faster than the script.
  await page.getByRole("button", { name: "Menu" }).click({ force: true });
  await expect(page.getByRole("menu")).toBeHidden();
  go();
  await expect(header).not.toHaveAttribute("inert");
  await page.getByRole("button", { name: "Menu" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
});
