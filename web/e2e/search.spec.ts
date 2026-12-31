import { expect, type Page, test as base } from "@playwright/test";
import { deafen, Device, editor, newTitle, openList } from "./app.ts";

const test = base.extend<{ device: Device }>({
  device: async ({ request, baseURL }, use) => use(new Device(request, baseURL!)),
  page: async ({ page }, use) => {
    await page.clock.install();
    await use(page);
  },
});
const isPhone = () => test.info().project.name === "phone";
const field = (page: Page) => page.getByPlaceholder("Search notes");
const titles = (page: Page) => page.locator("#rows a strong");
const below = (page: Page) => page.locator("#empty");
/** The search waits for a pause after the last key. */
const pause = (page: Page) => page.clock.runFor(300);
/** A word that no other test has */
const newWord = () => `w${crypto.randomUUID().slice(0, 8)}`;

async function openSearch(page: Page) {
  await page.goto("/");
  if (!isPhone()) await openList(page);
  await field(page).click();
}

test("the search finds words of both languages deep in a note, and shows their line", async ({ page, device }) => {
  const word = newWord();
  const filler = "এক দুই তিন\n".repeat(50);
  await device.create(`# ${word} one\n${filler}- **কিতাব** পড়ি`);
  await device.create(`# ${word} two\n${filler}কাজ and an umbrella`);
  await openSearch(page);
  await page.keyboard.type(`${word} কিতাব`);
  await pause(page);
  await expect(titles(page)).toHaveText([`${word} one`]);
  await expect(page.locator("#rows a span")).toHaveText("কিতাব পড়ি");
  await field(page).fill(`${word} কা`);
  await pause(page);
  await expect(titles(page)).toHaveText([`${word} two`]);
  await field(page).fill(`${word} UMBR`);
  await pause(page);
  await expect(page.locator("#rows a span")).toHaveText("কাজ and an umbrella");
  await field(page).fill(`${word} missing`);
  await pause(page);
  await expect(below(page)).toHaveText("No note has these words.");
  await expect(titles(page)).toHaveCount(0);
  await field(page).fill("");
  await expect(titles(page).filter({ hasText: word })).toHaveCount(2);
});

test("the words are not in an address", async ({ page }) => {
  const word = newWord();
  const seen: string[] = [];
  page.on("request", (request) => seen.push(request.url()));
  await openSearch(page);
  const asked = page.waitForRequest("**/api/search");
  await page.keyboard.type(word);
  await pause(page);
  expect((await asked).method()).toBe("POST");
  expect(seen.filter((url) => url.includes(word))).toEqual([]);
});

test("a late answer never replaces a newer one", async ({ page, device }) => {
  // A change by another test would start the same search again.
  await deafen(page);
  const [one, two] = [newWord(), newWord()];
  await device.create(`# ${one}`);
  await device.create(`# ${two}`);
  let open = () => {};
  const waiting = new Promise<void>((done) => (open = done));
  let held = false;
  await page.route("**/api/search", async (route) => {
    if (!route.request().postData()!.includes(one)) return route.continue();
    held = true;
    const response = await route.fetch();
    await waiting;
    await route.fulfill({ response });
  });
  // Counts the answers that the page has read.
  await page.addInitScript(() => {
    const counter = Object.assign(window, { answers: 0 });
    const { json } = Response.prototype;
    Response.prototype.json = async function () {
      const body = await json.call(this);
      if (this.url.endsWith("/api/search")) counter.answers++;
      return body;
    };
  });
  await openSearch(page);
  await page.keyboard.type(one);
  await pause(page);
  await expect.poll(() => held).toBe(true);
  await field(page).fill(two);
  await pause(page);
  await expect(titles(page)).toHaveText([two]);
  open();
  // Playwright hears of a response earlier than the page.
  await expect.poll(() => page.evaluate(() => (window as { answers?: number }).answers)).toBe(2);
  await expect(titles(page)).toHaveText([two]);
});

test("Enter right after the last key opens the found note, and not the first one of the old list", async ({ page, device }) => {
  const word = newWord();
  await device.create(`# ${word}`);
  await device.create(`# ${newTitle("Newer")}`);
  await openSearch(page);
  await expect(titles(page).filter({ hasText: word })).toBeVisible();
  await page.keyboard.type(word);
  await page.keyboard.press("Enter");
  await pause(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(word);
});

test("without a connection the loaded titles are searched, and the server again when it is back", async ({ page, device, context }) => {
  const word = newWord();
  await device.create(`# ${word}\nfirst line\n${"more\n".repeat(60)}deepword`);
  await openSearch(page);
  await expect(titles(page).filter({ hasText: word })).toBeVisible();
  await context.setOffline(true);
  await page.keyboard.type(`${word} FIRST`);
  await pause(page);
  await expect(below(page)).toHaveText("There is no connection. Only titles and previews were searched.");
  await expect(titles(page)).toHaveText([word]);
  await field(page).fill(`${word} deepword`);
  await pause(page);
  await expect(titles(page)).toHaveCount(0);
  await context.setOffline(false);
  await expect.poll(async () => (await pause(page), titles(page).count())).toBe(1);
  await expect(below(page)).toBeEmpty();
});

test("a search finds text that is not sent yet, and a change of another device", async ({ page, device, context }) => {
  const word = newWord();
  const note = await device.create(`# ${newTitle()}`);
  await page.goto("/#new");
  await editor(page).focus();
  await page.route("**/api/notes", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await page.keyboard.type(`# Draft\nwith ${word}`);
  await openList(page);
  await field(page).fill(word);
  await pause(page);
  await expect(titles(page)).toHaveText(["Draft"]);
  await device.save(note, `# Theirs\n${word}`);
  await expect.poll(async () => (await pause(page), titles(page).allTextContents())).toEqual(["Draft", "Theirs"]);
  await context.unrouteAll();
});

test("Escape after Enter opens nothing, also when the answer comes later", async ({ page, device }) => {
  await deafen(page);
  const word = newWord();
  await device.create(`# ${word}`);
  const open = await device.create(`# ${newTitle("Open")}`);
  let answer = () => {};
  const waiting = new Promise<void>((done) => (answer = done));
  await page.route("**/api/search", async (route) => {
    const response = await route.fetch();
    await waiting;
    await route.fulfill({ response });
  });
  await page.goto(isPhone() ? "/" : `/#${open.id}`);
  if (!isPhone()) await openList(page);
  await field(page).click();
  await page.keyboard.type(word);
  const asked = page.waitForRequest("**/api/search");
  await pause(page);
  await asked;
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  const address = page.url();
  const come = page.waitForResponse("**/api/search");
  answer();
  await (await come).finished();
  // The closed panel shows the answer in the end, so the page has read it. On a phone, Escape empties the field.
  if (isPhone()) await expect(field(page)).toHaveValue("");
  else await expect(page.locator("#rows a strong")).toHaveText([word]);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
  expect(page.url()).toBe(address);
});
