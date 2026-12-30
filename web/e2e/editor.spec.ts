import { expect, type Page, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { compose, cursorAfter, openNote, textOf } from "./note.ts";

const notes: { name: string; paragraphs: { text: string }[] }[] = JSON.parse(readFileSync("markdown/fixture.json", "utf8"));
const sample = notes[0]!.paragraphs.map((p) => p.text).join("");
/** Bangla words, as the steps of an input method */
const WORDS = [
  ["জ", "জ্", "জ্ঞ"],
  ["ক", "ক্", "ক্ষ"],
  ["স", "স্", "স্ত", "স্ত্", "স্ত্র"],
];

const line = (page: Page, n: number) => page.locator(".cm-line").nth(n);

test("marks are hidden until the cursor is on their line", async ({ page }) => {
  await openNote(page, "# One\n**two** and `three`\n- [ ] four\n> five\n");
  await expect(page.locator(".cm-line")).toHaveText(["One", "two and three", "four", "five", ""]);
  await cursorAfter(page, "two");
  await expect(page.locator(".cm-line")).toHaveText(["One", "**two** and `three`", "four", "five", ""]);
  await cursorAfter(page, "four");
  await expect(page.locator(".cm-line")).toHaveText(["One", "two and three", "- [ ] four", "five", ""]);
  await page.evaluate(() => window.note.view.contentDOM.blur());
  await expect(line(page, 2)).toHaveText("four");
});

test("the arrow keys move from line to line and show the marks there", async ({ page }) => {
  await openNote(page, "# One\n**two**\n_three_");
  await cursorAfter(page, "# One");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".cm-line")).toHaveText(["One", "**two**", "three"]);
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  expect(await textOf(page)).toBe("# One\n**two**!\n_three_");
});

test("fast keys around Enter are all there", async ({ page }) => {
  await openNote(page, "");
  await cursorAfter(page, "");
  await page.keyboard.type("one\ntwo\n\nthree");
  expect(await textOf(page)).toBe("one\ntwo\n\nthree");
});

test("a code block shows its fences as a whole, and follows a changed fence", async ({ page }) => {
  await openNote(page, "a\n```\n**b**\nc\n```\n**d**\n");
  await expect(page.locator(".cm-line")).toHaveText(["a", "", "**b**", "c", "", "d", ""]);
  await cursorAfter(page, "**b**");
  await expect(page.locator(".cm-line")).toHaveText(["a", "```", "**b**", "c", "```", "d", ""]);
  await cursorAfter(page, "a\n```");
  await page.keyboard.press("Backspace");
  // The last fence now opens a block.
  await expect(page.locator(".cm-line")).toHaveText(["a", "``", "b", "c", "", "**d**", ""]);
  await expect(page.locator(".nt-code-line")).toHaveCount(3);
});

test("a selection over several lines moves nothing", async ({ page }) => {
  await openNote(page, "**one**\n**two**\n**three**");
  await cursorAfter(page, "three");
  await page.keyboard.press("Shift+ArrowUp");
  await page.keyboard.press("Shift+ArrowUp");
  await expect(page.locator(".cm-line")).toHaveText(["one", "two", "**three**"]);
});

test("a click on a checkbox changes only its character", async ({ page }) => {
  await openNote(page, "- [ ] one\r\n  - [X] two\r\n");
  const boxes = page.getByRole("checkbox");
  await boxes.nth(0).click();
  expect(await textOf(page)).toBe("- [x] one\r\n  - [X] two\r\n");
  await boxes.nth(1).click();
  expect(await textOf(page)).toBe("- [x] one\r\n  - [ ] two\r\n");
  await expect(boxes.nth(0)).toBeChecked();
  await expect(page.locator(".cm-editor")).not.toHaveClass(/cm-focused/);
});

test("a click with Control opens a link", async ({ page, context }) => {
  await context.route("https://example.com/**", (route) => route.fulfill({ body: "ok" }));
  await openNote(page, "See [the site](https://example.com/জ্ঞ) now");
  const opened = context.waitForEvent("page");
  await page.locator(".nt-link").click({ modifiers: ["ControlOrMeta"] });
  expect(decodeURI((await opened).url())).toBe("https://example.com/জ্ঞ");
});

test("an old version cannot change and shows no marks", async ({ page }) => {
  await openNote(page, "# One\n- [ ] two", true);
  await line(page, 0).click();
  await page.keyboard.type("x");
  await page.getByRole("checkbox").click();
  await expect(line(page, 0)).toHaveText("One");
  expect(await textOf(page)).toBe("# One\n- [ ] two");
});

test("the text comes back unchanged", async ({ page }) => {
  for (const text of [sample, "a\r\n\tb  \r\n\r\n", "a\r\nb\nc\rd", "no end", "\n\n"]) {
    await openNote(page, text);
    await cursorAfter(page, text.slice(0, 1));
    expect(await textOf(page)).toBe(text);
  }
});

test("the markdown of the sample breaks no rule of the security policy", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  await openNote(page, sample);
  await expect(page.locator(".nt-h1")).toHaveCSS("font-size", "26px");
  await expect(page.locator(".nt-task").nth(3)).toHaveCSS("padding-left", "50px");
  expect(problems).toEqual([]);
});

test.describe("composition of Bangla", () => {
  /** The place where the words are typed: after `at` in `text`. */
  const places = {
    "an empty note": { text: "", at: "" },
    "the end of a line": { text: "আমি ", at: "আমি " },
    "bold text, before its closing mark": { text: "**বড়** x", at: "**বড়" },
    "a place right after a closing mark": { text: "x **বড়**\n_y_", at: "**বড়**" },
    "a heading": { text: "# \nx", at: "# " },
    "an empty list item": { text: "- a\n- \n- b", at: "a\n- " },
    "an empty nested task": { text: "- [ ] a\n  - [ ] \n- [x] b", at: "a\n  - [ ] " },
    "a line below hidden marks": { text: "**a** `b`\n\n- [ ] c", at: "`b`\n" },
  };
  for (const [name, { text, at }] of Object.entries(places)) {
    test(`in ${name}`, async ({ page, context }) => {
      await openNote(page, text);
      await cursorAfter(page, at);
      const ime = await context.newCDPSession(page);
      for (const steps of WORDS) {
        await compose(ime, steps);
        await page.keyboard.press("Space");
      }
      const split = text.indexOf(at) + at.length;
      const expected = `${text.slice(0, split)}জ্ঞ ক্ষ স্ত্র ${text.slice(split)}`;
      expect(await textOf(page)).toBe(expected);
      // What the page shows is the same, also after the marks are drawn again.
      const lines = expected.split("\n");
      const n = expected.slice(0, split).split("\n").length - 1;
      await expect(line(page, n)).toHaveText(lines[n]!, { useInnerText: true });
    });
  }

  test("a composition that was given up leaves nothing", async ({ page, context }) => {
    await openNote(page, "- [ ] a **b**");
    await cursorAfter(page, "a ");
    const ime = await context.newCDPSession(page);
    await ime.send("Input.imeSetComposition", { text: "জ্", selectionStart: 2, selectionEnd: 2 });
    await ime.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
    expect(await textOf(page)).toBe("- [ ] a **b**");
  });

  test("marks that a composition completes are drawn when it ends", async ({ page, context }, { project }) => {
    await openNote(page, "**ক*");
    await cursorAfter(page, "**ক*");
    const ime = await context.newCDPSession(page);
    await ime.send("Input.imeSetComposition", { text: "*", selectionStart: 1, selectionEnd: 1 });
    expect(await textOf(page)).toBe("**ক**");
    // On the phone the input method does not work on the page itself, so the marks can change at once.
    await expect(page.locator(".nt-bold")).toHaveCount(project.name === "phone" ? 1 : 0);
    await ime.send("Input.insertText", { text: "*" });
    await expect(page.locator(".nt-bold")).toHaveText("ক");
    expect(await textOf(page)).toBe("**ক**");
  });
});
