// Brings the text that the user types to the server and loses none of it. This file knows neither the page nor the
// browser, so that its tests are fast. `README.md` describes the rules under "Unsent text".
import { MAX_NOTE, type Note, type Problem, type Written } from "../shared/api.ts";

/** One request that writes a text. After a lost answer exactly the same request goes out again. */
export interface Write {
  save: string;
  /** Null creates a note. */
  id: string | null;
  base: number;
  text: string;
}

/** What the browser keeps of a text that the server may not have yet. */
export interface Kept {
  key: string;
  id: string | null;
  base: number;
  text: string;
  changedAt: number;
  /** The request without an answer. The server may have done it already. */
  sending: Write | null;
  /** The `save` of the request after that. A closing page sends it without waiting for the store, so it is here before. */
  next: string;
}

/** A text of the server. A higher version of a note is always newer. */
export type Fresh = Pick<Note, "version" | "text"> & Partial<Pick<Note, "deletedAt">>;

export interface Store {
  keys(): Promise<string[]>;
  get(key: string): Promise<Kept | undefined>;
  put(kept: Kept): Promise<void>;
  remove(key: string): Promise<void>;
}

/** Locks that all tabs of the browser share, and that end with their tab. */
export interface Locks {
  /** Gives a function that opens the lock again, or null when somebody has it. */
  take(name: string): Promise<(() => void) | null>;
  /** True when a tab works under this lock. The answer comes at once, for a page that is about to end. */
  busy(name: string): boolean;
  /** Waits for the lock, but not for ever. */
  during<T>(name: string, work: () => Promise<T>): Promise<T>;
}

export type Failure = { error: Problem | "offline" | "signed-out" };

export interface Server {
  /** `hurry` says that the page may end before the answer arrives. */
  write(write: Write, hurry: boolean): Promise<Written | Failure>;
  read(id: string): Promise<Note | Failure>;
}

/** Why a text is not on the server. The page tries again after the first three, and after the others only when the text changes. */
export type Trouble = "offline" | "signed-out" | "failed" | "too-large" | "not-unicode" | "refused";

/** After the last key, and at the latest during steady typing */
const QUIET = 2_000;
const STEADY = 10_000;
const FIRST_PAUSE = 2_000;
const LONGEST_PAUSE = 5 * 60_000;
/** A browser that cannot keep the text must not stop it from going out. */
const KEEP_LIMIT = 1_000;
/** The page opens after this time, also when the browser does not say what it kept. */
const ADOPT_LIMIT = 3_000;

const NEW = "new-";
/** Whether a name is the key of a draft that started as a new note, and not the ID of a note. */
export const isNew = (name: string) => name.startsWith(NEW);

const sleep = (time: number) => new Promise<void>((done) => setTimeout(done, time));

/** Fails when the work takes longer. */
export function within<T>(time: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error("no answer")), time)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

function unfit(text: string): "too-large" | "not-unicode" | null {
  if (!text.isWellFormed()) return "not-unicode";
  return text.length > MAX_NOTE || new TextEncoder().encode(text).length > MAX_NOTE ? "too-large" : null;
}

/** The text of one note as this tab has it. Two tabs with the same note have two drafts, and neither touches the other. */
export class Draft {
  readonly key: string;
  id: string | null;
  base: number;
  text: string;
  changedAt: number;
  /** Set when the server made a copy, because another device had changed the note. */
  conflictOf: string | null = null;
  /** The note is deleted on the server, or it is gone for good. A change of the text brings it back. */
  deleted: "deleted" | "gone" | null = null;
  /** An editor shows this draft. */
  open = false;
  /** An input method composes in the editor, so its text must not change now. */
  busy: () => boolean = () => false;

  readonly #box: Outbox;
  readonly #lock: Promise<(() => void) | null>;
  /** The text that the server has for `base`, or null when this is not known. */
  #saved: string | null;
  #sending: Write | null;
  #next: string;
  /** A newer text of the server that came while it could not take the place of the text here. */
  #later: Fresh | null = null;
  #newIdTried = false;
  /** The ID of a note that the server lost. The text becomes a new note. */
  #lostId: string | null = null;
  /** A request was on its way before, so its answer can be from long ago. */
  #repeats: boolean;

  #trouble: Trouble | null = null;
  #retry = false;
  #failures = 0;
  #retryAt: number | null = null;
  #quietAt: number | null = null;
  #steadyAt: number | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #run: Promise<void> | null = null;

  #stale = false;
  #keeping: Promise<void> | null = null;
  /** Whether the browser took the last text that it had to keep. Null before the first one. */
  #took: boolean | null;

  constructor(box: Outbox, start: Omit<Kept, "changedAt" | "sending" | "next"> & Partial<Kept>, saved: string | null, lock: Promise<(() => void) | null>) {
    this.#box = box;
    this.key = start.key;
    this.id = start.id;
    this.base = start.base;
    this.text = start.text;
    this.changedAt = start.changedAt ?? Date.now();
    this.#sending = start.sending ?? null;
    this.#next = start.next ?? crypto.randomUUID();
    // Another tab left it behind.
    this.#took = start.next ? true : null;
    this.#repeats = !!start.next;
    this.#saved = saved;
    this.#lock = lock.catch(() => null);
  }

  /** The server may not have the text. */
  get unsent(): boolean {
    return this.#sending !== null || this.text !== this.#saved;
  }

  get state(): "saved" | "sending" | Trouble {
    return this.unsent ? (this.#trouble ?? "sending") : "saved";
  }

  /** The browser would not have the text after a crash, and the server may not have it. */
  get unsafe(): boolean {
    return this.unsent && (this.#stale || !this.#took || this.#keeping !== null);
  }

  /** The browser cannot keep the text. */
  get broken(): boolean {
    return this.unsent && this.#took === false;
  }

  /** The browser has the text, apart from the last few milliseconds. */
  get kept(): boolean {
    return this.unsent && this.#took === true;
  }

  edit(text: string): void {
    if (text === this.text) return;
    const now = Date.now();
    this.text = text;
    this.changedAt = now;
    if (!this.#retry) this.#trouble = null;
    this.#quietAt = now + QUIET;
    this.#steadyAt ??= now + STEADY;
    void this.#keep();
    this.#plan();
    this.#box.changed(this);
  }

  /**
   * The one way for a text of the server into this draft. It must be newer than the text here, and there must be no
   * unsent text. A text that comes too early waits for that. An older one is a late answer and is dropped.
   * True when the draft is not older than this text.
   */
  follow(note: Fresh): boolean {
    if (note.version > Math.max(this.base, this.#later?.version ?? 0)) this.#later = note;
    this.#catchUp();
    return this.base >= note.version;
  }

  #catchUp(): void {
    const note = this.#later;
    if (!note || this.unsent) return;
    if (this.busy()) return this.#plan();
    this.#later = null;
    if (note.version <= this.base) return;
    this.deleted = note.deletedAt ? "deleted" : null;
    const same = note.text === this.text;
    this.base = note.version;
    this.text = this.#saved = note.text;
    if (!same) this.#box.replaced(this);
    this.#box.changed(this);
  }

  /**
   * What the server has, asked when this draft had the version `base`. A lower version, or no note at all, means that an
   * emergency restore of the server took this text away. Then it goes out again: beside another text it becomes a copy.
   */
  check(found: Note | Failure, base: number): void {
    if (this.unsent) return;
    if ("error" in found ? found.error === "not-found" && !this.deleted : found.version < base) {
      this.#saved = null;
      // Another tab may be first, and the user may have changed the note there since.
      this.#repeats = true;
      // All tabs and devices with this text send the same request, so the server makes one note from it.
      this.#next = `lost-${this.id}-${base}`;
      this.#box.changed(this);
      void this.send();
    } else if ("error" in found && (found.error === "gone" || found.error === "not-found")) {
      this.deleted = "gone";
      this.#box.changed(this);
    }
  }

  /** Sends what is there. In a hurry the request leaves before this function returns. */
  send(hurry = false): Promise<void> {
    if (this.#run) {
      if (hurry) void this.#keep(true);
      return this.#run;
    }
    clearTimeout(this.#timer);
    return (this.#run = this.#sendAll(hurry).finally(() => {
      this.#run = null;
      this.#plan();
      this.#box.changed(this);
      if (!this.open) this.close();
    }));
  }

  /** Sends until nothing is left or something goes wrong. True when the server has everything. */
  async settle(): Promise<boolean> {
    do await this.send();
    while (this.unsent && !this.#trouble);
    // Now `kept` says what is true.
    if (this.unsent) await this.#keeping;
    return !this.unsent;
  }

  /** The connection may be back. */
  wake(): void {
    if (this.#retryAt === null || this.#run) return;
    this.#retryAt = null;
    void this.send();
  }

  /** No editor shows this draft any more. It stays until its text is on the server. */
  close(): void {
    this.open = false;
    if (this.unsent || this.#run) return;
    clearTimeout(this.#timer);
    this.#box.drafts.delete(this.key);
    void this.#keep().then(async () => (await this.#lock)?.());
  }

  #plan(): void {
    clearTimeout(this.#timer);
    if (!this.unsent) {
      this.#quietAt = this.#steadyAt = this.#retryAt = null;
      // The user took back a change, or an input method composes.
      if (this.#later) this.#timer = setTimeout(() => this.#catchUp(), QUIET);
      return;
    }
    if (this.#run || (this.#trouble && !this.#retry)) return;
    const now = Date.now();
    const at = this.#retryAt ?? Math.min(this.#quietAt ?? now, this.#steadyAt ?? now);
    this.#timer = setTimeout(() => void this.send(), Math.max(0, at - now));
  }

  async #sendAll(hurry: boolean): Promise<void> {
    while (this.unsent) {
      if (!this.#sending) {
        const problem = unfit(this.text);
        if (problem) return this.#stop(problem);
        this.#sending = { save: this.#next, id: this.id, base: this.base, text: this.text };
        this.#next = crypto.randomUUID();
        this.#quietAt = this.#steadyAt = null;
      }
      const write = this.#sending;
      // The browser must know the request before the server does. Otherwise a new save after a crash could make a copy.
      const kept = this.#keep(hurry);
      if (!hurry) await Promise.race([kept, sleep(KEEP_LIMIT)]);
      this.#box.changed(this);
      const answer = await this.#box.write(write, hurry);
      if (!this.#take(write, answer)) return;
      hurry = false;
    }
  }

  /** True when another request must follow at once. */
  #take(write: Write, answer: Written | Failure): boolean {
    if (!("error" in answer)) {
      this.#sending = null;
      this.#newIdTried = false;
      this.#trouble = this.#retryAt = null;
      this.#retry = false;
      this.#failures = 0;
      const before = this.id ?? this.#lostId;
      this.#lostId = null;
      this.deleted = null;
      // What waits is a text of the first note, and this is a copy now.
      if (before !== answer.id) this.#later = null;
      this.id = answer.id;
      this.base = answer.version;
      this.#saved = write.text;
      if (answer.outcome === "conflict") this.conflictOf = answer.conflictOf ?? null;
      void this.#keep();
      this.#box.written(this, answer, before, write.text);
      if (this.#repeats && this.open) void this.#box.follow(answer.id);
      this.#repeats = false;
      return false;
    }
    switch (answer.error) {
      case "offline":
      case "signed-out":
      case "failed":
        this.#trouble = answer.error;
        this.#retry = this.#repeats = true;
        this.#retryAt = Date.now() + Math.min(FIRST_PAUSE * 2 ** this.#failures++, LONGEST_PAUSE);
        return false;
      case "not-found":
        if (write.id === null) break;
        // The server lost the note, for example in an emergency restore. The text becomes a new one.
        this.#sending = this.#later = null;
        // The server did not use this ID. See `check`.
        this.#next = write.save;
        this.#lostId = this.id;
        this.id = null;
        this.base = 0;
        this.#saved = "";
        void this.#keep();
        return true;
      case "save-id-used":
        if (this.#newIdTried) break;
        this.#newIdTried = true;
        this.#sending = null;
        return true;
    }
    this.#sending = null;
    this.#stop(answer.error === "too-large" || answer.error === "not-unicode" ? answer.error : "refused");
    return false;
  }

  /** The server will never take this text. It stays in the browser until the user changes it. */
  #stop(trouble: Trouble): void {
    this.#trouble = trouble;
    this.#retry = false;
    this.#retryAt = null;
    void this.#keep();
  }

  /** Brings the store up to date. One write at a time, and always the newest state. In a hurry it does not wait its turn. */
  #keep(hurry = false): Promise<void> {
    this.#stale = true;
    if (hurry && this.#keeping) void this.#store().catch(() => {});
    return (this.#keeping ??= this.#keepAll());
  }

  async #keepAll(): Promise<void> {
    const before = this.#took;
    while (this.#stale) {
      this.#stale = false;
      try {
        await within(KEEP_LIMIT, this.#store());
        this.#took = true;
      } catch {
        this.#took = false;
      }
    }
    this.#keeping = null;
    if (this.#took !== before) this.#box.changed(this);
  }

  async #store(): Promise<void> {
    await this.#lock;
    const { store } = this.#box;
    await (this.unsent ? store.put(this.#kept()) : store.remove(this.key));
  }

  #kept(): Kept {
    const { key, id, base, text, changedAt } = this;
    return { key, id, base, text, changedAt, sending: this.#sending, next: this.#next };
  }
}

interface Parts {
  store: Store;
  locks: Locks;
  server: Server;
  /** The text or the state of a draft changed. */
  onChange?: (draft: Draft) => void;
  /** `before` is the ID that the draft had until now. It also changes without a conflict, when the server lost the note. */
  onWritten?: (draft: Draft, answer: Written, before: string | null) => void;
  /** A newer text of the server took the place of the text of a draft. */
  onReplaced?: (draft: Draft) => void;
  /** Gives a text that the server has now to `heard` in the other tabs. */
  tell: (id: string, note: Fresh) => void;
}

/** All drafts of this tab: the one in the editor, and those that still wait for the server. */
export class Outbox {
  readonly drafts = new Map<string, Draft>();
  readonly store: Store;
  readonly #parts: Parts;
  /** The newest version of each note that this tab has heard of. */
  readonly #newest = new Map<string, number>();
  readonly #follows = new Map<string, { again: boolean; done: Promise<void> }>();

  constructor(parts: Parts) {
    this.#parts = parts;
    this.store = parts.store;
  }

  /** Starts a draft from a note of the server, or a new note. */
  open(note: (Fresh & { id: string }) | null): Draft {
    const key = `${note ? "" : NEW}${crypto.randomUUID()}`;
    const text = note?.text ?? "";
    const draft = new Draft(this, { key, id: note?.id ?? null, base: note?.version ?? 0, text }, text, this.#parts.locks.take(`draft:${key}`));
    draft.open = true;
    if (note?.deletedAt) draft.deleted = "deleted";
    this.drafts.set(key, draft);
    return draft;
  }

  /** The newest draft of a note, by the ID of the note or the key of the draft. */
  find(name: string): Draft | undefined {
    return this.unsent().find((draft) => draft.key === name || draft.id === name);
  }

  /** The drafts whose text the server may not have, the newest first. */
  unsent(): Draft[] {
    return [...this.drafts.values()].filter((draft) => draft.unsent).sort((a, b) => b.changedAt - a.changedAt);
  }

  /** Text would be lost if the page ended now. */
  get unsafe(): boolean {
    return this.unsent().some((draft) => draft.unsafe);
  }

  /**
   * Reads a note. When a newer version became known while the answer was on its way, that answer is late, and this asks
   * again. A version below one that was known before the question is not late: an emergency restore took the note back.
   */
  async read(id: string): Promise<Note | Failure> {
    const { locks, server } = this.#parts;
    const newest = () => this.#newest.get(id) ?? 0;
    // A tab that is sending this note goes first.
    await locks.during(`note:${id}`, async () => {});
    for (;;) {
      const known = newest();
      const found = await server.read(id).catch((): Failure => ({ error: "offline" }));
      if ("error" in found || newest() <= Math.max(known, found.version)) return found;
    }
  }

  /**
   * Looks for a newer text of an open note. Call it at any time and as often as you like: one question is on its way at
   * a time, and calls in the meantime cause one more.
   */
  follow(id: string): Promise<void> {
    const running = this.#follows.get(id);
    if (running) {
      running.again = true;
      return running.done;
    }
    const mine = { again: false, done: Promise.resolve() };
    this.#follows.set(id, mine);
    const ask = async () => {
      do {
        mine.again = false;
        const before = this.#of(id).map((draft) => [draft, draft.base] as const);
        const found = await this.read(id);
        if (!("error" in found)) this.heard(id, found);
        for (const [draft, base] of before) if (draft.id === id) draft.check(found, base);
      } while (mine.again);
      this.#follows.delete(id);
    };
    return (mine.done = ask());
  }

  /** The server said that a note has a new version. */
  async news(id: string, version: number): Promise<void> {
    // It can come before the answer to the request that made this note. Then no draft has the ID yet, and `written` looks here.
    this.#learn(id, version);
    const behind = () => this.#of(id).some((draft) => draft.base < version);
    if (!behind()) return;
    // It can be the save of this tab or of another one, and then its answer has the version too.
    await this.#parts.locks.during(`note:${id}`, async () => {});
    if (behind()) await this.follow(id);
  }

  #of(id: string): Draft[] {
    return [...this.drafts.values()].filter((draft) => draft.id === id);
  }

  #learn(id: string, version: number): void {
    this.#newest.set(id, Math.max(this.#newest.get(id) ?? 0, version));
  }

  /** The server has this text. The news can come late, twice and in any order. */
  heard(id: string, note: Fresh): void {
    this.#learn(id, note.version);
    for (const draft of this.#of(id)) draft.follow(note);
  }

  /** This tab wrote a text. The other tabs are the same device, so they go on from it at once. */
  wrote(id: string, note: Fresh): void {
    this.#parts.tell(id, note);
    this.heard(id, note);
  }

  /** Takes over what a closed or crashed tab left behind, and sends it. False when the browser does not say what it has. */
  async adopt(): Promise<boolean> {
    const keys = await within(ADOPT_LIMIT, this.store.keys()).catch(() => null);
    if (!keys) return false;
    await Promise.all(
      keys.map(async (key) => {
        // A tab that is still open has this lock.
        const release = this.drafts.has(key) ? null : await this.#parts.locks.take(`draft:${key}`).catch(() => null);
        if (!release) return;
        // The other tab may have finished between the two steps.
        const kept = await within(ADOPT_LIMIT, this.store.get(key)).catch(() => undefined);
        if (!kept) return release();
        const draft = new Draft(this, kept, null, Promise.resolve(release));
        this.drafts.set(key, draft);
        void draft.send();
      }),
    );
    return true;
  }

  /** The page is hidden and may never come back. */
  hide(): void {
    for (const draft of this.unsent()) void draft.send(true);
  }

  wake(): void {
    for (const draft of this.unsent()) draft.wake();
  }

  /** Sends everything. True when the server has all of it. */
  async settle(): Promise<boolean> {
    return (await Promise.all(this.unsent().map((draft) => draft.settle()))).every(Boolean);
  }

  changed(draft: Draft): void {
    this.#parts.onChange?.(draft);
  }

  replaced(draft: Draft): void {
    this.#parts.onReplaced?.(draft);
  }

  written(draft: Draft, answer: Written, before: string | null, text: string): void {
    this.#parts.onWritten?.(draft, answer, before);
    this.wrote(answer.id, { version: answer.version, text });
    if (before !== answer.id && this.#newest.get(answer.id)! > answer.version) void this.follow(answer.id);
  }

  async write(write: Write, hurry: boolean): Promise<Written | Failure> {
    const { locks, server } = this.#parts;
    const go = () => server.write(write, hurry).catch((): Failure => ({ error: "offline" }));
    if (!write.id) return go();
    // The saves of one note go one after the other over all tabs, and a tab that wants to read it waits too.
    const name = `note:${write.id}`;
    // A hidden page has no time to wait. When another tab sends this note, the store has the text, and it goes out later.
    if (!hurry || locks.busy(name)) return locks.during(name, go);
    const answer = go();
    void locks.during(name, () => answer);
    return answer;
  }
}
