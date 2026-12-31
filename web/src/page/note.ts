import type { Markdown } from "../shared/markdown.ts";
import { byId, make } from "./dom.ts";
import { createEditor, type Editor } from "./editor.ts";
import type { Draft, Trouble } from "./outbox.ts";
import { SIGN_IN } from "./server.ts";

const KEPT = "The text is kept in this browser.";
const STATES: Record<"saved" | "deleted" | "sending" | Trouble, string> = {
  saved: "Saved",
  deleted: "Deleted",
  sending: "Sending…",
  offline: "Not sent. ",
  failed: "Not sent. ",
  "signed-out": "Not sent. ",
  "too-large": "Not sent. This note is larger than 1 MB.",
  "not-unicode": "Not sent. The text has a broken character.",
  refused: "Not sent. The server refused it. ",
};

/** The editor with what is above it: the conflict and the state of the save. */
export class NoteScreen {
  draft: Draft | null = null;
  #editor: Editor | null = null;
  #shown = "";
  #lineShown = "";

  constructor(
    readonly markdown: Markdown,
    /** Whether the first note of a conflict can be opened, as far as the page knows. */
    readonly hasFirst: (first: string, copy: string) => boolean,
    readonly restore: (id: string) => void,
  ) {
    // The space below the text belongs to the note.
    byId("text").addEventListener("mousedown", (event) => {
      if (event.target !== event.currentTarget || !this.#editor) return;
      event.preventDefault();
      const { view } = this.#editor;
      view.focus();
      view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
    });
    // Safari on a phone does not make the page smaller when the keyboard opens. The cursor must stay above it.
    window.visualViewport?.addEventListener("resize", () => {
      const view = this.#editor?.view;
      if (view?.hasFocus) view.dispatch({ scrollIntoView: true });
    });
  }

  open(draft: Draft): void {
    this.close();
    this.draft = draft;
    draft.open = true;
    draft.busy = () => editor.view.compositionStarted;
    const editor = createEditor({
      parent: byId("text"),
      markdown: this.markdown,
      text: draft.text,
      onChange: () => draft.edit(editor.text()),
    });
    this.#editor = editor;
    this.#shown = "";
    byId("alarm").textContent = "";
    this.showState();
  }

  close(): void {
    const { draft } = this;
    if (!draft) return;
    this.draft = null;
    draft.busy = () => false;
    this.#editor?.view.destroy();
    this.#editor = null;
    if (draft.unsent) void draft.send();
    draft.close();
  }

  focus(): void {
    this.#editor?.view.focus();
  }

  /** The draft has a newer text of the server. */
  reload(): void {
    if (this.draft) this.#editor?.load(this.draft.text);
  }

  title(): string {
    return this.markdown.title(this.draft?.text ?? "");
  }

  /** What happened to the whole note. The same words again would make a screen reader say them again. */
  #showLine({ id, deleted, conflictOf }: Draft): void {
    const conflict = conflictOf !== null && this.hasFirst(conflictOf, id!) ? conflictOf : null;
    const shown = [id, deleted, conflict].join();
    if (shown === this.#lineShown) return;
    this.#lineShown = shown;
    const parts: (Node | string)[] = [];
    if (deleted === "deleted") {
      const button = make("button", {}, "Restore");
      button.addEventListener("click", () => this.restore(id!));
      parts.push("This note is deleted. A change brings it back. ", button);
    } else if (deleted) parts.push("This note was deleted for good. A change brings it back.");
    else if (conflict) parts.push("This note also changed on another device. You are typing in a copy. ", make("a", { href: `#${conflict}` }, "Open the other version"));
    byId("conflict").replaceChildren(...parts);
  }

  showState(): void {
    const { draft } = this;
    if (!draft) return;
    this.#showLine(draft);
    const { broken, kept } = draft;
    const state = draft.id === null && !draft.unsent ? "new" : draft.deleted && !draft.unsent ? "deleted" : draft.state;
    const shown = [state, broken, kept].join();
    if (shown === this.#shown) return;
    this.#shown = shown;
    const text = broken ? "Not sent, and not kept in this browser. Leave the page open. " : state === "new" ? "" : STATES[state];
    const bad = broken || !["new", "saved", "deleted", "sending"].includes(state);
    const element = byId("state");
    element.toggleAttribute("data-bad", bad);
    element.replaceChildren(text);
    if (["offline", "failed", "refused"].includes(state) && kept) element.append(KEPT);
    if (state === "signed-out") {
      // Only this page has a text that the browser cannot keep, so the login gets a tab of its own.
      const place = broken ? { target: "_blank", rel: "noopener noreferrer" } : {};
      element.append(make("a", { href: SIGN_IN, ...place }, "Sign in again"), kept ? `. ${KEPT}` : "");
    }
    // A screen reader hears only of a problem and of its end, and not of every save.
    if (bad) byId("alarm").textContent = element.textContent;
    else if (state === "saved" && byId("alarm").textContent) byId("alarm").textContent = "Saved";
  }
}
