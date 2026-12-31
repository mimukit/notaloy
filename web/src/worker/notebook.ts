import { DurableObject } from "cloudflare:workers";
import wasm from "../../markdown/markdown.wasm";
import { type Changes, checkOf, type Found, LOGIN_ENDED, type LoginEntry, type News, type Note, type NoteList, type NoteSummary, type OldVersion, PING, PONG, type Refusal, TIME_IS_UP, type Written } from "../shared/api";
import { Markdown, NO_TITLE } from "../shared/markdown";
import type { Env } from "./env";
import type { Visitor } from "./login";
import { Logins } from "./logins";
import { fileNames } from "./names";
import { migrate } from "./schema";
import { SearchIndex } from "./search";
import { zip, type ZipFile } from "./zip";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** How long a deleted note and the answer to a write stay. */
const MONTH = 30 * DAY;
const KEEP_EVERY = 10 * MINUTE;
const KEPT_VERSIONS = 50;

/** The Worker says in this header of a request for a WebSocket when the login ends. */
export const LIVE_UNTIL = "Live-Until";
/** And in this one the ID of its session, only with the built-in login. */
export const LIVE_SESSION = "Live-Session";
/** After this time a page must connect again, and so pass the login check again. */
const LIVE_LIMIT = 15 * MINUTE;
/** The page sends only a short ping. */
const MAX_MESSAGE = 1000;

const SIGNED_OUT: Refusal = { error: "signed-out" };

/** The answer to an emergency restore must leave before the object ends. */
const LAST_WORDS = 1_000;

/** Cloudflare's point-in-time recovery. It does not exist on a local machine, so tests replace it. */
type Recovery = Pick<DurableObjectStorage, "getBookmarkForTime" | "onNextSessionRestoreBookmark"> & { restart: () => void };

const SUMMARY = `id, version, title, preview, created_at AS createdAt, updated_at AS updatedAt,
  deleted_at AS deletedAt, conflict_of AS conflictOf`;

type Row = Record<string, SqlStorageValue>;

interface Current {
  id: string;
  version: number;
  textVersion: number;
  updatedAt: number;
  deletedAt: number | null;
  text: string;
}

/** Whether the text is still the one that the sender saw. A delete and its undo change only the version. */
const isCurrent = (note: Current, base: number) => base >= note.textVersion && base <= note.version;

/**
 * Holds all notes of a deployment. There is only one. The Worker has checked the login and the shape of every request
 * before. A refusal is a normal answer here, because the text of an error could reach a log.
 *
 * The body of a request can arrive long after its headers, and the login can end in between. So everything that comes with
 * a body, and everything that changes something, takes the visitor and looks at the login once more in the moment of the
 * action, with no `await` between the two.
 */
export class Notebook extends DurableObject<Env> {
  readonly #markdown = new Markdown(wasm);
  /** The number of the last change. */
  #last = 0;
  #alarm: number | null = null;
  /** When something is 30 days old. It is stored, because finding it reads every remembered answer. */
  #purge: number | null = null;
  readonly #index: SearchIndex;
  readonly #logins: Logins;
  recovery: Recovery;
  /** An emergency restore takes back whatever is written now. */
  #ending = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#index = new SearchIndex(ctx.storage, this.#markdown);
    this.#logins = new Logins(ctx.storage);
    this.recovery = {
      getBookmarkForTime: (time) => ctx.storage.getBookmarkForTime(time),
      onNextSessionRestoreBookmark: (bookmark) => ctx.storage.onNextSessionRestoreBookmark(bookmark),
      restart: () => ctx.abort("emergency restore"),
    };
    // The runtime answers a ping without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    void ctx.blockConcurrencyWhile(async () => {
      migrate(ctx.storage);
      this.#last = this.#rows<{ last: number }>(
        "SELECT coalesce(max(version), 0) AS last FROM (SELECT version FROM notes UNION ALL SELECT version FROM removed_notes)",
      )[0]!.last;
      this.#alarm = await ctx.storage.getAlarm();
      // Before the second schema change, the alarm had no other purpose.
      this.#purge = ctx.storage.kv.get<number | null>("purge") ?? this.#alarm;
      this.#logins.start();
      // Usually it is set already. An emergency restore can bring back rows whose alarm has rung.
      await this.#setAlarm();
    });
  }

  list(): NoteList {
    return { number: this.#last, notes: this.#rows(`SELECT ${SUMMARY} FROM notes WHERE deleted_at IS NULL ORDER BY updated_at DESC, id`) };
  }

  deleted(): NoteList {
    return { number: this.#last, notes: this.#rows(`SELECT ${SUMMARY} FROM notes WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC, id`) };
  }

  /**
   * What changed after a number, with deleted notes. An emergency restore takes back everything in this database, so the
   * object cannot know that there was one. The receiver finds out with `check`.
   */
  async changes(since: number): Promise<Changes> {
    const full = since === 0 || since > this.#last;
    const after = full ? 0 : since;
    const answer = {
      number: this.#last,
      full,
      notes: this.#rows<NoteSummary>(`SELECT ${SUMMARY} FROM notes WHERE version > ? ORDER BY version`, after),
      removed: full ? [] : this.#rows<{ id: string }>("SELECT id FROM removed_notes WHERE version > ? ORDER BY version", after).map(({ id }) => id),
    };
    return { ...answer, check: await checkOf(this.#rows<NoteSummary>("SELECT id, version FROM notes")) };
  }

  read(id: string): Note | Refusal {
    const note = this.#rows<Note & Row>(`SELECT ${SUMMARY}, text FROM notes WHERE id = ?`, id)[0];
    if (note) return note;
    // The user deleted it. A note that is not known at all can be lost, and a page that still has it sends it again.
    return { error: this.#rows("SELECT id FROM removed_notes WHERE id = ?", id).length ? "gone" : "not-found" };
  }

  search(visitor: Visitor, words: string): Found | Refusal {
    if (!this.#mayGoOn(visitor)) return SIGNED_OUT;
    return this.#index.find(words);
  }

  /** The texts before the present one, the newest first. */
  versions(id: string): { versions: OldVersion[] } | Refusal {
    const note = this.#current(id);
    if (!note) return { error: "not-found" };
    return {
      versions: this.#rows(
        "SELECT version, saved_at AS savedAt FROM note_versions WHERE note_id = ? AND version < ? ORDER BY version DESC",
        id,
        note.textVersion,
      ),
    };
  }

  version(id: string, version: number): (OldVersion & { text: string }) | Refusal {
    return (
      this.#rows<OldVersion & { text: string } & Row>(
        "SELECT version, saved_at AS savedAt, text FROM note_versions WHERE note_id = ? AND version = ?",
        id,
        version,
      )[0] ?? { error: "not-found" }
    );
  }

  create(visitor: Visitor, save: string, text: string): Promise<Written | Refusal> {
    return this.#once(visitor, save, ["create", text], (now) => this.#insert(crypto.randomUUID(), text, now, null));
  }

  save(visitor: Visitor, id: string, save: string, base: number, text: string): Promise<Written | Refusal> {
    return this.#once(visitor, save, ["save", id, base, text], (now) => {
      const note = this.#current(id);
      if (!note) {
        // An edit wins over a delete, also when the note is gone for good. An ID that never existed is refused.
        const gone = this.#rows("DELETE FROM removed_notes WHERE id = ? RETURNING id", id).length;
        return gone ? this.#insert(id, text, now, null) : { error: "not-found" };
      }
      // The text of a deleted note is in its history already, so the sender's text can take its place.
      if (note.deletedAt === null && note.text !== text && !isCurrent(note, base)) {
        this.#keep(id, now);
        return { ...this.#insert(crypto.randomUUID(), text, now, id), outcome: "conflict", conflictOf: id };
      }
      if (note.text !== text) this.#keep(id, now, KEEP_EVERY);
      return this.#write(note, text, now);
    });
  }

  restoreVersion(visitor: Visitor, id: string, version: number, save: string, base: number): Promise<Written | Refusal> {
    return this.#once(visitor, save, ["restore version", id, version, base], (now) => {
      const note = this.#current(id);
      const old = this.version(id, version);
      if (!note || "error" in old) return { error: "not-found" };
      if (!isCurrent(note, base)) return { error: "changed" };
      if (note.text !== old.text) this.#keep(id, now);
      return this.#write(note, old.text, now);
    });
  }

  remove(visitor: Visitor, id: string, save: string, base: number): Promise<Written | Refusal> {
    return this.#once(visitor, save, ["delete", id, base], (now) => {
      const note = this.#current(id);
      if (!note) return { error: "not-found" };
      if (note.deletedAt !== null) return { outcome: "deleted", id, version: note.version };
      // Another device wrote a newer text, and an edit wins over a delete.
      if (!isCurrent(note, base)) return { error: "changed" };
      this.#keep(id, now);
      const next = this.#next(now);
      this.#rows("UPDATE notes SET version = ?, deleted_at = ? WHERE id = ?", next, now, id);
      return { outcome: "deleted", id, version: next };
    });
  }

  restore(visitor: Visitor, id: string, save: string): Promise<Written | Refusal> {
    return this.#once(visitor, save, ["restore", id], (now) => {
      const note = this.#current(id);
      if (!note) return { error: "not-found" };
      const { version } = this.#write(note, note.text, now);
      return { outcome: "restored", id, version };
    });
  }

  /** All notes that are not deleted, as a zip of `.md` files. */
  download(): ReadableStream<Uint8Array> {
    const notes = this.#rows<{ id: string; title: string; createdAt: number; conflictOf: string | null }>(
      `SELECT id, iif(title = ?1 AND instr(text, ?1) = 0, '', title) AS title, created_at AS createdAt, conflict_of AS conflictOf
       FROM notes WHERE deleted_at IS NULL ORDER BY created_at, rowid`,
      NO_TITLE,
    );
    const names = fileNames(notes);
    const read = (id: string) => this.#current(id);
    function* files(): Generator<ZipFile> {
      for (const [i, { id }] of notes.entries()) {
        // Read now, so that only one text is in memory. The note may have changed or gone since the start.
        const note = read(id);
        if (note?.deletedAt === null) yield { name: names[i]!, time: note.updatedAt, data: new TextEncoder().encode(note.text) };
      }
    }
    return zip(files());
  }

  // The built-in login. password.ts has checked the password, and gives only hashes of cookies and tokens.

  visitor(hash: string, kind: Visitor["kind"]): Visitor | null {
    return this.#logins.find(hash, kind, Date.now());
  }

  #mayGoOn(visitor: Visitor): boolean {
    return this.#logins.holds(visitor, Date.now());
  }

  /** Signs a browser in, unless `password` is null because it was wrong. When it is not 0, the answer is how long the sender must wait. */
  async signIn(password: string | null, sender: string, hash: string, name: string): Promise<number> {
    const now = Date.now();
    const wait = this.#logins.check(password !== null, sender, now);
    if (!wait && password !== null) this.#hangUp(await this.#logins.signIn(password, hash, name, now));
    await this.#setAlarm();
    return wait;
  }

  logins(): { logins: LoginEntry[] } {
    return { logins: this.#logins.list(Date.now()) };
  }

  addToken(visitor: Visitor, hash: string, name: string): { id: string } | Refusal {
    if (!this.#mayGoOn(visitor)) return SIGNED_OUT;
    return { id: this.#logins.addToken(hash, name, Date.now()) };
  }

  /** Ends one session or one token. It is fine when it is gone already. */
  endLogin(visitor: Visitor, id: string): { ended: number } | Refusal {
    if (!this.#mayGoOn(visitor)) return SIGNED_OUT;
    return this.#hangUp(this.#logins.end("SELECT ?", id));
  }

  /** Signs every browser out. The tokens stay. */
  endSessions(visitor: Visitor): { ended: number } | Refusal {
    if (!this.#mayGoOn(visitor)) return SIGNED_OUT;
    return this.#hangUp(this.#logins.end("SELECT id FROM logins WHERE kind = 'person'"));
  }

  /** Closes the WebSockets of sessions that ended. */
  #hangUp(ended: string[]): { ended: number } {
    for (const id of ended) for (const socket of this.ctx.getWebSockets(id)) socket.close(LOGIN_ENDED);
    return { ended: ended.length };
  }

  /**
   * Cloudflare's emergency restore: the whole database goes back to a time or to a bookmark. The answer has the bookmark
   * that undoes it. The object ends a moment later, and it starts again with the old data.
   */
  async takeBack(visitor: Visitor, to: number | string): Promise<{ undo: string } | Refusal> {
    const now = Date.now();
    if (typeof to === "number" && (to > now || to <= now - MONTH)) return { error: "too-old" };
    let undo: string;
    try {
      const bookmark = typeof to === "number" ? await this.recovery.getBookmarkForTime(to) : to;
      if (!this.#mayGoOn(visitor)) return SIGNED_OUT;
      undo = await this.recovery.onNextSessionRestoreBookmark(bookmark);
    } catch {
      return { error: "no-recovery" };
    }
    this.#ending = true;
    setTimeout(() => this.recovery.restart(), LAST_WORDS);
    return { undo };
  }

  /** Closes the WebSockets whose time is up, and removes what is older than 30 days. */
  override async alarm(): Promise<void> {
    this.#alarm = null;
    const now = Date.now();
    this.#sockets(now);
    this.#logins.clean(now);
    if (this.#purge !== null && this.#purge <= now) {
      const removed = this.#transaction(() => {
        const old = this.#rows<{ id: string }>("SELECT id FROM notes WHERE deleted_at <= ?", now - MONTH).map(({ id }) => {
          const version = this.#next(now);
          this.#rows("DELETE FROM note_versions WHERE note_id = ?", id);
          this.#rows("DELETE FROM notes WHERE id = ?", id);
          this.#rows("INSERT INTO removed_notes VALUES (?, ?)", id, version);
          return { id, version };
        });
        this.#index.forget(old.map(({ id }) => id));
        this.#rows("DELETE FROM answers WHERE at <= ?", now - MONTH);
        return old;
      });
      for (const note of removed) this.#tell({ type: "changed", ...note, removed: true });
      this.#setPurge(this.#nextPurge());
    }
    await this.#setAlarm();
  }

  /** Opens a WebSocket for a page. The Worker has checked its login. */
  override async fetch(request: Request): Promise<Response> {
    const session = request.headers.get(LIVE_SESSION);
    // It may have ended after the Worker asked.
    if (session && !this.#logins.has(session)) return new Response("Sign in first.", { status: 403 });
    const { 0: client, 1: server } = new WebSocketPair();
    // Not `server.accept()`: this way the object can leave memory while pages stay connected.
    this.ctx.acceptWebSocket(server, session ? [session] : []);
    // The socket keeps this value also while the object is not in memory.
    server.serializeAttachment(Math.min(Number(request.headers.get(LIVE_UNTIL)), Date.now() + LIVE_LIMIT));
    server.send(JSON.stringify({ type: "hello" } satisfies News));
    await this.#setAlarm();
    return new Response(null, { status: 101, webSocket: client });
  }

  /** The page only listens. */
  override webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    if ((typeof message === "string" ? message.length : message.byteLength) > MAX_MESSAGE) socket.close(1009);
  }

  /** Answers the goodbye of a page, so that both sides forget the connection. */
  override webSocketClose(socket: WebSocket): void {
    socket.close();
  }

  /** The WebSockets that may hear something. It closes those whose time is up. */
  #sockets(now: number): WebSocket[] {
    return this.ctx.getWebSockets().filter((socket) => {
      if ((socket.deserializeAttachment() as number) > now) return true;
      socket.close(TIME_IS_UP);
      return false;
    });
  }

  /** Tells every open page. They hear it only after the change is stored. */
  #tell(news: News): void {
    try {
      for (const socket of this.#sockets(Date.now())) {
        try {
          socket.send(JSON.stringify(news));
        } catch {
          // This page is just leaving. It asks for changes when it comes back.
        }
      }
    } catch {
      // The change is stored, so its sender must hear that it is.
    }
  }

  /** Runs a write in one transaction and remembers its answer. The same write again only gets that answer. */
  async #once(visitor: Visitor, save: string, asked: (string | number)[], work: (now: number) => Written | Refusal): Promise<Written | Refusal> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(asked)));
    const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
    // The sender tries again, and then the old data is back.
    if (this.#ending) return { error: "failed" };
    if (!this.#mayGoOn(visitor)) return SIGNED_OUT;
    const now = Date.now();
    const before = this.#last;
    const result = this.#transaction((): Written | Refusal => {
      const first = this.#rows<{ asked: string; answer: string }>("SELECT asked, answer FROM answers WHERE save_id = ?", save)[0];
      if (first) return first.asked === hash ? (JSON.parse(first.answer) as Written) : { error: "save-id-used" };
      const answer = work(now);
      if (!("error" in answer)) this.#rows("INSERT INTO answers VALUES (?, ?, ?, ?)", save, hash, JSON.stringify(answer), now);
      return answer;
    });
    // Not for a repeated write, and not when the text was the same.
    if (this.#last !== before && !("error" in result)) this.#tell({ type: "changed", id: result.id, version: result.version });
    // Usually an earlier time is known already.
    const due = now + ("outcome" in result && result.outcome === "deleted" ? MONTH : MONTH + DAY);
    if (this.#purge === null || due < this.#purge) {
      this.#setPurge(due);
      await this.#setAlarm();
    }
    return result;
  }

  /** Does all of the work or nothing, also for the number of the last change. */
  #transaction<T>(work: () => T): T {
    const last = this.#last;
    try {
      return this.ctx.storage.transactionSync(work);
    } catch (error) {
      this.#last = last;
      throw error;
    }
  }

  /** When the oldest thing must go. Answers wait one more day, so that one alarm removes many. */
  #nextPurge(): number | null {
    const { due } = this.#rows<{ due: number | null }>(
      "SELECT min(due) AS due FROM (SELECT min(deleted_at) + ?1 AS due FROM notes UNION ALL SELECT min(at) + ?1 + ?2 FROM answers)",
      MONTH,
      DAY,
    )[0]!;
    return due;
  }

  #setPurge(due: number | null): void {
    this.ctx.storage.kv.put("purge", due);
    this.#purge = due;
  }

  /** Sets the alarm for the next thing to do, unless an earlier one is set. That one then sets the next. */
  async #setAlarm(): Promise<void> {
    const now = Date.now();
    // A socket that was just closed can still be in this list.
    const ends = this.ctx.getWebSockets().map((socket) => socket.deserializeAttachment() as number).filter((end) => end > now);
    const next = Math.min(this.#purge ?? Infinity, this.#logins.due ?? Infinity, ...ends);
    if (next >= (this.#alarm ?? Infinity)) return;
    this.#alarm = next;
    await this.ctx.storage.setAlarm(next);
  }

  #rows<T extends object = Row>(query: string, ...values: (string | number | null)[]): T[] {
    return this.ctx.storage.sql.exec<Row>(query, ...values).toArray() as unknown as T[];
  }

  #current(id: string): Current | undefined {
    return this.#rows<Current>(
      "SELECT id, version, text_version AS textVersion, updated_at AS updatedAt, deleted_at AS deletedAt, text FROM notes WHERE id = ?",
      id,
    )[0];
  }

  /**
   * The next number. It follows the clock, so that after an emergency restore no number is used a second time for
   * another text.
   */
  #next(now: number): number {
    return (this.#last = Math.max(this.#last + 1, now));
  }

  #insert(id: string, text: string, now: number, conflictOf: string | null): Written {
    const version = this.#next(now);
    this.#rows(
      `INSERT INTO notes (id, version, text_version, title, preview, created_at, updated_at, conflict_of, text)
       VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?5, ?6, ?7)`,
      id,
      version,
      this.#markdown.title(text),
      this.#markdown.preview(text),
      now,
      conflictOf,
      text,
    );
    return { outcome: "saved", id, version };
  }

  /** Copies the present text of a note into its history, unless a version was kept in the last `pause` milliseconds. */
  #keep(id: string, now: number, pause = 0): void {
    if (pause) {
      const newest = this.#rows<{ kept: number }>("SELECT kept_at AS kept FROM note_versions WHERE note_id = ? ORDER BY version DESC LIMIT 1", id)[0];
      // When the clock went back, the time since then is not known.
      if (newest && now >= newest.kept && now - newest.kept <= pause) return;
    }
    // The same text can be there already, for example after a delete and its undo.
    this.#rows(
      `INSERT OR IGNORE INTO note_versions (note_id, version, saved_at, kept_at, text)
       SELECT id, text_version, updated_at, ?, text FROM notes WHERE id = ?`,
      now,
      id,
    );
    this.#rows(
      `DELETE FROM note_versions WHERE note_id = ?1
       AND version <= (SELECT version FROM note_versions WHERE note_id = ?1 ORDER BY version DESC LIMIT 1 OFFSET ?2)`,
      id,
      KEPT_VERSIONS,
    );
  }

  /** Gives a note this text, and brings it back when it was deleted. */
  #write(note: Current, text: string, now: number): Written {
    const { id } = note;
    if (note.text === text && note.deletedAt === null) return { outcome: "saved", id, version: note.version };
    const version = this.#next(now);
    if (note.text === text) {
      this.#rows("UPDATE notes SET version = ?, deleted_at = NULL WHERE id = ?", version, id);
    } else {
      this.#rows(
        `UPDATE notes SET version = ?1, text_version = ?1, title = ?2, preview = ?3, updated_at = ?4, deleted_at = NULL, text = ?5
         WHERE id = ?6`,
        version,
        this.#markdown.title(text),
        this.#markdown.preview(text),
        now,
        text,
        id,
      );
    }
    return { outcome: "saved", id, version };
  }
}
