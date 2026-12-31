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

/** How many UTF-16 units the words of a search may have, and how many notes it finds. */
export const MAX_WORDS = 200;
export const SEARCH_LIMIT = 50;

/** The answer to a search, the newest text first. Here `preview` is the line with a found word. */
export interface Found {
  notes: NoteSummary[];
  /** More notes than these have the words. */
  more: boolean;
}

/** What the server says over the WebSocket. It never holds a part of a note. */
export type News =
  | { type: "hello" }
  /** The note has this version now. With `removed` it is gone for good. */
  | { type: "changed"; id: string; version: number; removed?: true };

/** The page sends the first word to see that its connection still works, and the runtime answers with the second. */
export const PING = "ping";
export const PONG = "pong";
/** The code of a WebSocket that ends because of its age. A new one passes the login check again. */
export const TIME_IS_UP = 4001;
/** The code of a WebSocket whose login was ended by its owner. */
export const LOGIN_ENDED = 4003;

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

/** Who is signed in. */
export interface Me {
  kind: "person" | "device";
  name: string;
  /** Only with the built-in login: the ID of this session. */
  session?: string;
}

/** A browser that is signed in, or a token of a program. Only with the built-in login. */
export interface LoginEntry {
  id: string;
  kind: "person" | "device";
  name: string;
  createdAt: number;
  /** At most one hour old */
  usedAt: number;
}

export interface NewToken {
  id: string;
  /** The server does not keep it, so this is the only time to see it. */
  token: string;
}

export const MAX_TOKEN_NAME = 60;

/** Must be in the request for an emergency restore, so that nobody starts one by mistake. */
export const TAKE_BACK = "take back all notes";

export type Problem =
  | "bad-request"
  | "changed"
  | "failed"
  | "gone"
  | "no-recovery"
  | "not-found"
  | "not-unicode"
  | "persons-only"
  | "save-id-used"
  | "signed-out"
  | "too-large"
  | "too-old"
  | "wrong-method";

export interface Refusal {
  error: Problem;
}
