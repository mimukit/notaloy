import { type CDPSession, expect, type Page } from "@playwright/test";
import type { Editor } from "../src/page/editor.ts";

declare global {
  interface Window {
    note: Editor;
  }
}

/** Puts only an editor on the page, without the app. It comes from the same file that the app uses. */
export async function openNote(page: Page, text: string, readOnly = false) {
  await page.route("**/main.js", (route) => route.fulfill({ contentType: "text/javascript", body: "" }));
  await page.goto("/");
  await page.evaluate(
    async ({ text, readOnly }) => {
      const file = "/editor.js";
      const { createEditor, loadMarkdown } = (await import(file)) as typeof import("../src/page/editor.ts");
      window.note = createEditor({ parent: document.querySelector("main")!, markdown: await loadMarkdown(), text, readOnly });
    },
    { text, readOnly },
  );
}

export const textOf = (page: Page) => page.evaluate(() => window.note.text());

/** Puts the cursor right after the first place of `text`, and gives the editor the focus. */
export async function cursorAfter(page: Page, text: string) {
  await page.evaluate((text) => {
    const { view } = window.note;
    const at = view.state.doc.toString().indexOf(text);
    if (at < 0) throw new Error("not in the note");
    view.focus();
    view.dispatch({ selection: { anchor: at + text.length } });
  }, text);
  await expect(page.locator(".cm-editor")).toHaveClass(/cm-focused/);
}

/** Types as an input method does: each step replaces the one before, and the last one stays. */
export async function compose(ime: CDPSession, steps: string[]) {
  for (const text of steps) await ime.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  await ime.send("Input.insertText", { text: steps.at(-1)! });
}
