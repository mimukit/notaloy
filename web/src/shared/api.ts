/** What the page and the Worker say to each other. `README.md` describes each address. */

/** The largest note, in bytes of UTF-8. */
export const MAX_NOTE = 1_000_000;

export interface NoteSummary {
  id: string;
  /** Grows with each change of any note. Send it as `base` when you change this note. */
  version: number;
  title: string;
  preview: string;
  /** All times are milliseconds since 1970. */
  createdAt: number;
  /** When the text changed last. */
  updatedAt: number;
  deletedAt: number | null;
  /** For a conflict copy: the note it was made from, which may be gone by now. */
  conflictOf: string | null;
}

export interface Note extends NoteSummary {
  text: string;
}

export interface NoteList {
  /** The number of the last change, for `changes`. */
  number: number;
  notes: NoteSummary[];
}

export interface Changes extends NoteList {
  /** The notes are all notes, so the receiver forgets every other one. */
  full: boolean;
  /** Notes that are gone for good. */
  removed: string[];
  /** `checkOf` all notes here. When the receiver's notes give another value after this answer, it asks again with 0. */
  check: string;
}

/** SHA-256 in hexadecimal over one line `ID VERSION` for each note, also for deleted ones, sorted and each with `\n`. */
export async function checkOf(notes: Pick<NoteSummary, "id" | "version">[]): Promise<string> {
  const lines = notes.map(({ id, version }) => `${id} ${version}\n`).sort();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(lines.join("")));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface OldVersion {
  version: number;
  /** When this text was new. */
  savedAt: number;
}

/** The answer to each write. The sender goes on with this `id` and this `version`. */
export interface Written {
  outcome: "saved" | "conflict" | "deleted" | "restored";
  id: string;
  version: number;
  /** For a conflict: the note that keeps its newer text. `id` is then the copy with the text that was sent. */
  conflictOf?: string;
}

export type Problem = "bad-request" | "changed" | "failed" | "not-found" | "not-unicode" | "save-id-used" | "too-large" | "wrong-method";

export interface Refusal {
  error: Problem;
}
