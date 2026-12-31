import { type Found, MAX_WORDS, type NoteSummary, SEARCH_LIMIT } from "../shared/api.ts";
import type { Markdown } from "../shared/markdown.ts";
import { byId, make, moveFocus } from "./dom.ts";
import type { Draft, Failure } from "./outbox.ts";
import { type Answer, api, failed } from "./server.ts";
import { shortTime } from "./time.ts";

interface Entry {
  /** The ID of the note, or the key of a draft that the server does not know yet. */
  name: string;
  title: string;
  preview: string;
  time: string;
  /** Only for a text that the server may not have, so its search cannot find it. */
  text?: string;
}

/** The notes of the server, with the unsent texts of this tab on top. */
function entries(notes: NoteSummary[], drafts: Draft[], markdown: Markdown): Entry[] {
  const unsent = drafts.map((draft) => ({
    name: draft.id ?? draft.key,
    title: markdown.title(draft.text),
    preview: markdown.preview(draft.text),
    time: draft.state === "sending" ? "Sending…" : "Not sent",
    text: draft.text,
  }));
  const names = new Set(unsent.map((entry) => entry.name));
  const sent = notes.filter(({ id }) => !names.has(id)).map((note) => ({
    name: note.id,
    title: note.title,
    preview: note.conflictOf ? `Copy. ${note.preview}` : note.preview,
    time: shortTime(note.updatedAt),
  }));
  return [...unsent, ...sent];
}

const plain = (text: string) => text.normalize("NFC").toLowerCase();
const has = (words: string, text: string) => plain(words).split(/\s+/).every((word) => plain(text).includes(word));

/** After the last key in the search field */
const SEARCH_PAUSE = 200;
/** Why only the loaded titles and previews are searched */
const INSTEAD = "Only titles and previews were searched.";
const REASONS: Partial<Record<Failure["error"], string>> = {
  offline: `There is no connection. ${INSTEAD}`,
  "signed-out": `Your login has ended. ${INSTEAD}`,
};

export interface ListActions {
  open: (name: string) => void;
  restore: (id: string) => void;
  /** The link at the end: to the deleted notes, or back. */
  end: () => void;
  escape: (event: KeyboardEvent) => void;
}

/** The search field and the rows. On a phone they are a screen, and on a desktop they are in the panel. */
export class NoteList {
  readonly root = byId("finder");
  readonly #search = byId<HTMLInputElement>("search").querySelector("input")!;
  readonly #rows = byId("rows");
  readonly #empty = byId("empty");
  readonly #end = byId("end");
  #notes: NoteSummary[] | null = null;
  #drafts: Draft[] = [];
  #current: string | null = null;
  /** The answer to the words in the field. The server has it until the next change of a note. */
  #found: Answer<Found> | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Grows with each question, so that a late answer changes nothing. */
  #asked = 0;
  /** The answer to the words in the field is not here yet. */
  #searching = false;
  /** The user pressed Enter before the answer came. */
  #openFirst = false;

  constructor(
    readonly markdown: Markdown,
    readonly actions: ListActions,
  ) {
    this.#search.maxLength = MAX_WORDS;
    this.#search.addEventListener("input", () => {
      this.#openFirst = false;
      this.#ask(SEARCH_PAUSE);
    });
    this.#end.addEventListener("click", () => actions.end());
    this.root.addEventListener("keydown", (event) => this.#key(event));
  }

  /** `null` means that the notes are not known yet. */
  showNotes(notes: NoteSummary[] | null, drafts: Draft[], current: string | null): void {
    this.#mode("notes");
    this.#notes = notes;
    this.#drafts = drafts;
    this.#current = current;
    this.#draw();
  }

  /** The notes of the server changed, so the answer to a search may be another one now. */
  searchAgain(): void {
    if (this.#words) this.#ask(0);
  }

  showDeleted(notes: NoteSummary[] | null): void {
    this.#mode("deleted");
    this.#replace(
      (notes ?? []).map((note) => {
        const restore = make("button", { className: "link", textContent: "Restore", ariaLabel: `Restore ${note.title}` });
        restore.addEventListener("click", () => this.actions.restore(note.id));
        const when = `Deleted ${shortTime(note.deletedAt!).replace(/^[TY]/, (letter) => letter.toLowerCase())}`;
        return make("div", { className: "row" }, make("strong", {}, note.title), restore, make("span", {}, when));
      }),
    );
    this.#empty.textContent = notes && (notes.length ? "Notes stay here for 30 days." : "Nothing was deleted in the last 30 days.");
  }

  clearSearch(): void {
    this.#search.value = "";
    this.#ask(0);
  }

  get #words(): string {
    return this.#search.value.trim();
  }

  /** Asks the server for the words in the field. What is on the screen stays until the answer comes. */
  #ask(pause: number): void {
    clearTimeout(this.#timer);
    const mine = ++this.#asked;
    const words = this.#words;
    this.#searching = !!words;
    if (!words) {
      this.#found = null;
      return this.#draw();
    }
    this.#timer = setTimeout(async () => {
      const answer = await api.search(words);
      if (mine !== this.#asked) return;
      this.#found = answer;
      this.#searching = false;
      this.#draw();
      // The list can be closed by now.
      if (this.#openFirst && this.#search.offsetParent) this.#rows.querySelector("a")?.click();
      this.#openFirst = false;
    }, pause);
  }

  /** What belongs in the list now, and the words below it. */
  #result(): [entries: Entry[], text: string] {
    const { markdown } = this;
    const all = entries(this.#notes ?? [], this.#drafts, markdown);
    const words = this.#words;
    const answer = this.#found;
    if (!words || !answer) return [all, !this.#notes || all.length ? "" : "No notes yet."];
    if (failed(answer)) {
      const found = all.filter(({ title, preview, text }) => has(words, text ?? `${title} ${preview}`));
      return [found, REASONS[answer.error] ?? `The server had a problem. ${INSTEAD}`];
    }
    const found = entries(answer.notes, this.#drafts, markdown).filter(({ text }) => text === undefined || has(words, text));
    if (answer.more) return [found, `These are the ${SEARCH_LIMIT} newest notes with these words.`];
    return [found, found.length ? "" : "No note has these words."];
  }

  focus(): void {
    (this.#search.offsetParent ? this.#search : this.#end).focus();
  }

  #mode(mode: "notes" | "deleted"): void {
    byId("search").hidden = mode === "deleted";
    byId("heading").hidden = mode === "notes";
    this.#end.textContent = mode === "notes" ? "Recently deleted" : "All notes";
  }

  #draw(): void {
    if (byId("search").hidden) return;
    const [found, text] = this.#result();
    this.#replace(
      found.map(({ name, title, preview, time }) => {
        const row = make("a", { className: "row", href: `#${name}` }, make("strong", {}, title), make("time", {}, time), make("span", {}, preview));
        if (name === this.#current) row.setAttribute("aria-current", "page");
        row.addEventListener("click", (event) => {
          // With a key held down, the browser opens a tab.
          if (event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          this.actions.open(name);
        });
        return row;
      }),
    );
    if (this.#empty.textContent !== text) this.#empty.textContent = text;
  }

  /** Puts new rows in the place of the old ones. The focus stays on its row. */
  #replace(rows: HTMLElement[]): void {
    const focused = this.#rows.contains(document.activeElement) ? document.activeElement!.getAttribute("href") : null;
    this.#rows.replaceChildren(...rows.map((row) => make("li", {}, row)));
    this.#empty.hidden = false;
    if (focused) (rows.find((row) => row.getAttribute("href") === focused) ?? this.#search).focus();
  }

  #key(event: KeyboardEvent): void {
    const inSearch = document.activeElement === this.#search;
    const rows = [...this.#rows.querySelectorAll<HTMLElement>("a, button")];
    // Chrome would first empty the field.
    if (inSearch && event.key === "Escape" && !event.isComposing) {
      this.#openFirst = false;
      return this.actions.escape(event);
    }
    if (inSearch && event.key === "Enter" && !event.isComposing) {
      // The rows still belong to the words from before.
      if (this.#searching) this.#openFirst = true;
      else rows[0]?.click();
      return;
    }
    // Here these keys move the cursor in the field.
    if (inSearch && (event.key === "Home" || event.key === "End")) return;
    if (event.isComposing) return;
    moveFocus(event, [...(this.#search.offsetParent ? [this.#search] : []), ...rows, this.#end]);
  }
}
