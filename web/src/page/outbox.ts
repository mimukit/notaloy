// Brings the text that the user types to the server and loses none of it. This file knows neither the page nor the
// browser, so that its tests are fast. `README.md` describes the rules under "Unsent text".
import { MAX_NOTE, type Problem, type Written } from "../shared/api.ts";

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
}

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
  /** Waits for the lock, but not for ever. */
  during<T>(name: string, work: () => Promise<T>): Promise<T>;
}

export type Failure = { error: Problem | "offline" | "signed-out" };

export interface Server {
  /** `hurry` says that the page may end before the answer arrives. */
  write(write: Write, hurry: boolean): Promise<Written | Failure>;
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

const sleep = (time: number) => new Promise<void>((done) => setTimeout(done, time));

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
  /** An editor shows this draft. */
  open = false;

  readonly #box: Outbox;
  readonly #lock: Promise<(() => void) | null>;
  /** The text that the server has for `base`, or null when this is not known. */
  #saved: string | null;
  #sending: Write | null = null;
  #newIdTried = false;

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
  #broken = false;

  constructor(box: Outbox, start: Omit<Kept, "changedAt" | "sending"> & Partial<Kept>, saved: string | null, lock: Promise<(() => void) | null>) {
    this.#box = box;
    this.key = start.key;
    this.id = start.id;
    this.base = start.base;
    this.text = start.text;
    this.changedAt = start.changedAt ?? Date.now();
    this.#sending = start.sending ?? null;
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
    return this.unsent && (this.#stale || this.#broken || this.#keeping !== null);
  }

  /** The browser cannot keep the text. */
  get broken(): boolean {
    return this.unsent && this.#broken;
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

  /** Takes a newer text of the server. False when there is unsent text, which always stays. */
  follow(note: { version: number; text: string }): boolean {
    if (this.unsent || this.#run) return false;
    this.base = note.version;
    this.text = this.#saved = note.text;
    return true;
  }

  /** Sends what is there. In a hurry the request leaves before this function returns. */
  send(hurry = false): Promise<void> {
    if (this.#run) return this.#run;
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
    if (!this.unsent) this.#quietAt = this.#steadyAt = this.#retryAt = null;
    if (!this.unsent || this.#run || (this.#trouble && !this.#retry)) return;
    const now = Date.now();
    const at = this.#retryAt ?? Math.min(this.#quietAt ?? now, this.#steadyAt ?? now);
    this.#timer = setTimeout(() => void this.send(), Math.max(0, at - now));
  }

  async #sendAll(hurry: boolean): Promise<void> {
    while (this.unsent) {
      if (!this.#sending) {
        const problem = unfit(this.text);
        if (problem) return this.#stop(problem);
        this.#sending = { save: crypto.randomUUID(), id: this.id, base: this.base, text: this.text };
        this.#quietAt = this.#steadyAt = null;
      }
      const write = this.#sending;
      // The browser must know the request before the server does. Otherwise a new save after a crash could make a copy.
      const kept = this.#keep();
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
      this.id = answer.id;
      this.base = answer.version;
      this.#saved = write.text;
      if (answer.outcome === "conflict") this.conflictOf = answer.conflictOf ?? null;
      void this.#keep();
      this.#box.written(this, answer);
      return false;
    }
    switch (answer.error) {
      case "offline":
      case "signed-out":
      case "failed":
        this.#trouble = answer.error;
        this.#retry = true;
        this.#retryAt = Date.now() + Math.min(FIRST_PAUSE * 2 ** this.#failures++, LONGEST_PAUSE);
        return false;
      case "not-found":
        if (write.id === null) break;
        // The server lost the note, for example in an emergency restore. The text becomes a new one.
        this.#sending = null;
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

  /** Brings the store up to date. One write at a time, and always the newest state. */
  #keep(): Promise<void> {
    this.#stale = true;
    return (this.#keeping ??= this.#keepAll());
  }

  async #keepAll(): Promise<void> {
    await this.#lock;
    const before = this.#broken;
    while (this.#stale) {
      this.#stale = false;
      try {
        if (this.unsent) await this.#box.store.put(this.#kept());
        else await this.#box.store.remove(this.key);
        this.#broken = false;
      } catch {
        this.#broken = true;
      }
    }
    this.#keeping = null;
    if (this.#broken !== before) this.#box.changed(this);
  }

  #kept(): Kept {
    return { key: this.key, id: this.id, base: this.base, text: this.text, changedAt: this.changedAt, sending: this.#sending };
  }
}

interface Parts {
  store: Store;
  locks: Locks;
  server: Server;
  /** The text or the state of a draft changed. */
  onChange?: (draft: Draft) => void;
  onWritten?: (draft: Draft, answer: Written) => void;
}

/** All drafts of this tab: the one in the editor, and those that still wait for the server. */
export class Outbox {
  readonly drafts = new Map<string, Draft>();
  readonly store: Store;
  readonly #parts: Parts;

  constructor(parts: Parts) {
    this.#parts = parts;
    this.store = parts.store;
  }

  /** Starts a draft from a note of the server, or a new note. */
  open(note: { id: string; version: number; text: string } | null): Draft {
    const key = crypto.randomUUID();
    const text = note?.text ?? "";
    const draft = new Draft(this, { key, id: note?.id ?? null, base: note?.version ?? 0, text }, text, this.#parts.locks.take(`draft:${key}`));
    draft.open = true;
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

  /** Takes over what a closed or crashed tab left behind, and sends it. */
  async adopt(): Promise<void> {
    const keys = await this.store.keys().catch(() => []);
    await Promise.all(
      keys.map(async (key) => {
        // A tab that is still open has this lock.
        const release = this.drafts.has(key) ? null : await this.#parts.locks.take(`draft:${key}`).catch(() => null);
        if (!release) return;
        // The other tab may have finished between the two steps.
        const kept = await this.store.get(key).catch(() => undefined);
        if (!kept) return release();
        const draft = new Draft(this, kept, null, Promise.resolve(release));
        this.drafts.set(key, draft);
        void draft.send();
      }),
    );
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

  written(draft: Draft, answer: Written): void {
    this.#parts.onWritten?.(draft, answer);
  }

  async write(write: Write, hurry: boolean): Promise<Written | Failure> {
    const { locks, server } = this.#parts;
    const go = () => server.write(write, hurry).catch((): Failure => ({ error: "offline" }));
    if (!write.id) return go();
    // Another tab that wants to read this note waits until the newer text is there.
    const name = `note:${write.id}`;
    if (!hurry) return locks.during(name, go);
    const answer = go();
    void locks.during(name, () => answer);
    return answer;
  }
}
