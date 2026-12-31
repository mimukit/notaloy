import { type Found, type NoteSummary, SEARCH_LIMIT } from "../shared/api";
import type { Markdown } from "../shared/markdown";

const SNIPPET_LENGTH = 160;
/** How much of the line stands before the first found word. */
const BEFORE = 40;
/** A transaction with more notes would need much memory after an upgrade. */
const BATCH = 100;

// The same letters as in the table `search`, see schema.ts.
const WORDS = /[\p{L}\p{N}\p{Co}\p{Mn}\p{Mc}]+/gu;

/**
 * One form for texts that look the same: NFC, without joiners and other characters that nobody sees. A word such as
 * র‍্যাব is typed with a joiner or without one, and a joiner would end the word in the index.
 */
const normal = (text: string) => text.normalize("NFC").replace(/\p{Default_Ignorable_Code_Point}/gu, "");

/** As the index does it: no capitals, and no accents on Latin, Greek and Cyrillic letters. The signs of Bangla stay. */
const fold = (word: string) => word.toLowerCase().normalize("NFD").replace(/[\u0300-\u036F]/g, "");

/**
 * The search words as a query. Each one is in quotes, so nothing that the user types is a command. A word finds every
 * word that begins with it, because the user still types and because Bangla puts its endings there. Null without words.
 */
export function queryFor(words: string): string | null {
  const parts = normal(words).split(/[\s\p{Cc}]+/u).filter((part) => part.match(WORDS));
  return parts.length ? parts.map((part) => `"${part.replaceAll('"', '""')}"*`).join(" AND ") : null;
}

/** Cuts a long line around a found word, between two words where that is possible. */
function cut(line: string, at: number): string {
  const space = line.slice(Math.max(0, at - BEFORE), at).search(/\s/);
  const start = at <= BEFORE ? 0 : space < 0 ? at : at - BEFORE + space + 1;
  let part = line.slice(start, start + SNIPPET_LENGTH);
  if (start + SNIPPET_LENGTH < line.length) part = `${part.replace(/\s\S*$/, "").replace(/[\uD800-\uDBFF]$/, "")}…`;
  return (start ? "…" : "") + part;
}

/**
 * The search index. It holds the words of the notes and not their texts. A save does not touch it: a search first brings
 * in the notes that changed, so its answer is always complete, and saves cost no more rows. `README.md` has the numbers.
 */
export class SearchIndex {
  constructor(
    readonly storage: DurableObjectStorage,
    readonly markdown: Markdown,
  ) {}

  /** The newest notes with all of these words. */
  find(words: string): Found {
    const query = queryFor(words);
    if (!query) return { notes: [], more: false };
    this.update();
    const { sql } = this.storage;
    const notes = sql
      .exec(
        `SELECT id, version, title, preview, created_at AS createdAt, updated_at AS updatedAt, deleted_at AS deletedAt, conflict_of AS conflictOf
         FROM search JOIN searched ON number = search.rowid JOIN notes ON id = note_id
         WHERE search MATCH ? AND deleted_at IS NULL ORDER BY updated_at DESC, id LIMIT ?`,
        query,
        SEARCH_LIMIT + 1,
      )
      .toArray() as unknown as NoteSummary[];
    const wanted = (normal(words).match(WORDS) ?? []).map(fold);
    return {
      notes: notes.slice(0, SEARCH_LIMIT).map((note) => ({ ...note, preview: this.#snippet(this.#text(note.id), wanted, note.title) ?? note.preview })),
      more: notes.length > SEARCH_LIMIT,
    };
  }

  /** Brings in the notes whose text is not the one in the index. When it stops in the middle, the next call goes on. */
  update(): void {
    const { sql } = this.storage;
    const changed = sql
      .exec<{ id: string; version: number }>(
        `SELECT id, notes.text_version AS version FROM notes LEFT JOIN searched ON note_id = id
         WHERE deleted_at IS NULL AND searched.text_version IS NOT notes.text_version`,
      )
      .toArray();
    while (changed.length) {
      this.storage.transactionSync(() => {
        for (const { id, version } of changed.splice(0, BATCH)) {
          const { number } = sql
            .exec<{ number: number }>(
              `INSERT INTO searched (note_id, text_version) VALUES (?, ?)
               ON CONFLICT (note_id) DO UPDATE SET text_version = excluded.text_version RETURNING number`,
              id,
              version,
            )
            .one();
          sql.exec("INSERT OR REPLACE INTO search (rowid, text) VALUES (?, ?)", number, normal(this.#text(id)));
        }
      });
    }
  }

  /** Forgets notes that are gone for good, with all their words. */
  forget(ids: string[]): void {
    const { sql } = this.storage;
    let known = false;
    for (const id of ids) {
      for (const { number } of sql.exec<{ number: number }>("DELETE FROM searched WHERE note_id = ? RETURNING number", id).toArray()) {
        sql.exec("DELETE FROM search WHERE rowid = ?", number);
        known = true;
      }
    }
    // The line above only marks the words as deleted. This one writes the index again without them.
    if (known) sql.exec("INSERT INTO search (search) VALUES ('optimize')");
  }

  #text(id: string): string {
    return this.storage.sql.exec<{ text: string }>("SELECT text FROM notes WHERE id = ?", id).one().text;
  }

  /** The first line below the title with a found word, without its marks. */
  #snippet(text: string, wanted: string[], title: string): string | null {
    for (const [raw] of text.matchAll(/[^\n]+/g)) {
      if (!this.#place(normal(raw), wanted)) continue;
      const line = normal(this.markdown.plain(raw));
      const place = this.#place(line, wanted);
      if (place && line !== normal(title)) return cut(line, place.index);
    }
    return null;
  }

  #place(line: string, wanted: string[]): RegExpExecArray | undefined {
    for (const word of line.matchAll(WORDS)) {
      const folded = fold(word[0]);
      if (wanted.some((start) => folded.startsWith(start))) return word;
    }
    return undefined;
  }
}
