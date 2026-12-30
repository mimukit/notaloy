import type { NoteSummary } from "../shared/api.ts";
import type { Markdown } from "../shared/markdown.ts";
import { byId, make, moveFocus } from "./dom.ts";
import type { Draft } from "./outbox.ts";
import { shortTime } from "./time.ts";

interface Entry {
  /** The ID of the note, or the key of a draft that the server does not know yet. */
  name: string;
  title: string;
  preview: string;
  time: string;
}

/** The notes of the server, with the unsent texts of this tab on top. */
export function entries(notes: NoteSummary[], drafts: Draft[], markdown: Markdown): Entry[] {
  const unsent = drafts.map((draft) => ({
    name: draft.id ?? draft.key,
    title: markdown.title(draft.text),
    preview: markdown.preview(draft.text),
    time: draft.state === "sending" ? "Sending…" : "Not sent",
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
  #entries: Entry[] | null = null;
  #current: string | null = null;

  constructor(readonly actions: ListActions) {
    this.#search.addEventListener("input", () => this.#draw());
    this.#end.addEventListener("click", () => actions.end());
    this.root.addEventListener("keydown", (event) => this.#key(event));
  }

  /** `null` means that the notes are not known yet. */
  showNotes(entries: Entry[] | null, current: string | null): void {
    this.#mode("notes");
    this.#entries = entries;
    this.#current = current;
    this.#draw();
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
    const words = plain(this.#search.value).split(/\s+/).filter(Boolean);
    const found = (this.#entries ?? []).filter((entry) => {
      const text = plain(`${entry.title} ${entry.preview}`);
      return words.every((word) => text.includes(word));
    });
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
    this.#empty.textContent = !this.#entries || found.length ? "" : words.length ? "No title or preview has these words." : "No notes yet.";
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
    if (inSearch && event.key === "Escape" && !event.isComposing) return this.actions.escape(event);
    if (inSearch && event.key === "Enter" && !event.isComposing) return rows[0]?.click();
    // Here these keys move the cursor in the field.
    if (inSearch && (event.key === "Home" || event.key === "End")) return;
    if (event.isComposing) return;
    moveFocus(event, [...(this.#search.offsetParent ? [this.#search] : []), ...rows, this.#end]);
  }
}
