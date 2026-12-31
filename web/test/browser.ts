// A small browser for the tests of the outbox: a server with the rules of notebook.ts, one store and the locks that all
// tabs share, and tabs that can crash. Everything takes some fake milliseconds.
import type { Note, Written } from "../src/shared/api";
import { type Failure, type Kept, type Locks, Outbox, type Write } from "../src/page/outbox";

const sleep = (time: number) => new Promise<void>((done) => setTimeout(done, time));
const never = new Promise<never>(() => {});

export class FakeServer {
  readonly notes = new Map<string, { version: number; text: string; old: string[] }>();
  /** The text of each version of each note, by `ID VERSION` */
  readonly texts = new Map<string, string>();
  readonly answers = new Map<string, { asked: string; answer: Written }>();
  /** Every request that arrived. */
  readonly arrived: Write[] = [];
  conflicts = 0;
  #number = 0;

  write(write: Write): Written | Failure {
    this.arrived.push(write);
    const asked = JSON.stringify([write.id, write.base, write.text]);
    const first = this.answers.get(write.save);
    if (first) return first.asked === asked ? first.answer : { error: "save-id-used" };
    const answer = this.#work(write);
    if (!("error" in answer)) this.answers.set(write.save, { asked, answer });
    return answer;
  }

  read(id: string): Note | Failure {
    const note = this.notes.get(id);
    if (!note) return { error: "not-found" };
    const { version, text } = note;
    return { id, version, text, title: "", preview: "", createdAt: 0, updatedAt: 0, deletedAt: null, conflictOf: null };
  }

  #work({ id, base, text }: Write): Written | Failure {
    if (id === null) return this.#insert(text);
    const note = this.notes.get(id);
    if (!note) return { error: "not-found" };
    if (note.text === text) return { outcome: "saved", id, version: note.version };
    if (base !== note.version) {
      this.conflicts++;
      return { ...this.#insert(text), outcome: "conflict", conflictOf: id };
    }
    note.old.push(note.text);
    note.text = text;
    note.version = ++this.#number;
    this.texts.set(`${id} ${note.version}`, text);
    return { outcome: "saved", id, version: note.version };
  }

  #insert(text: string): Written {
    const id = `note-${++this.#number}`;
    this.notes.set(id, { version: this.#number, text, old: [] });
    this.texts.set(`${id} ${this.#number}`, text);
    return { outcome: "saved", id, version: this.#number };
  }

  has(text: string): boolean {
    return [...this.notes.values()].some((note) => note.text === text || note.old.includes(text));
  }
}

export type Weather = "good" | "offline" | "answer lost" | "signed-out" | "failed";

export class Browser {
  readonly server = new FakeServer();
  readonly kept = new Map<string, Kept>();
  /** The notes that some tab got an answer for. */
  readonly known = new Set<string>();
  readonly #locks = new Map<string, Tab>();
  /** What happens to the next request. */
  weather: () => Weather = () => "good";
  storeWorks = true;
  /** The store answers never. */
  storeHangs = false;
  /** What the outbox must never do */
  readonly problems: string[] = [];
  /** Runs when a save made a conflict copy, with the key of its draft. */
  onCopy: (key: string) => void = () => {};
  /** How long the answer to a read is on its way */
  readTime: () => number = () => 40;
  /** Requests on their way for each note, from all tabs. There must never be two, except when a page is hidden. */
  readonly flying = new Set<string>();
  tabs: Tab[] = [];

  tab(): Tab {
    const tab = new Tab(this, this.#locks);
    this.tabs.push(tab);
    return tab;
  }

  /** A tab that the system stopped keeps its lock for ever. */
  freeze(lock: string): void {
    const tab = this.tab();
    this.tabs.pop();
    this.#locks.set(lock, tab);
  }

  crash(tab: Tab): void {
    tab.alive = false;
    this.tabs = this.tabs.filter((other) => other !== tab);
    for (const [name, owner] of this.#locks) if (owner === tab) this.#locks.delete(name);
    for (const id of tab.flying) this.flying.delete(id);
  }
}

export class Tab {
  alive = true;
  readonly outbox: Outbox;
  /** The notes for which this tab has a request on its way, without those of a hidden page */
  readonly flying = new Set<string>();
  /** The notes that this tab asks for just now */
  readonly reading = new Set<string>();

  constructor(
    readonly browser: Browser,
    owners: Map<string, Tab>,
  ) {
    /** A dead tab gets no answer any more. */
    const step = async <T>(time: number, work: () => T | Promise<T>): Promise<T> => {
      if (!this.alive) return never;
      await sleep(time);
      if (!this.alive) return never;
      return work();
    };
    const stored = <T>(work: () => T) =>
      step(3, () => {
        if (!browser.storeWorks) throw new Error("full");
        return browser.storeHangs ? never : work();
      });
    /** What has left the page is done, also when the page ends now. */
    const changed = async (work: () => void): Promise<void> => {
      if (!this.alive) return never;
      const { storeWorks, storeHangs } = browser;
      await sleep(3);
      if (storeWorks && !storeHangs) work();
      if (!this.alive || storeHangs) return never;
      if (!storeWorks) throw new Error("full");
    };
    const locks: Locks = {
      busy: (name) => owners.has(name),
      take: (name) =>
        step(1, () => {
          if (owners.has(name)) return null;
          owners.set(name, this);
          return () => void owners.delete(name);
        }),
      during: async (name, work) => {
        const limit = Date.now() + 5000;
        while (await step(1, () => owners.has(name))) {
          if (Date.now() > limit) return work();
          await sleep(5);
        }
        owners.set(name, this);
        return work().finally(() => this.alive && owners.delete(name));
      },
    };
    this.outbox = new Outbox({
      store: {
        keys: () => stored(() => [...browser.kept.keys()]),
        get: (key) => stored(() => structuredClone(browser.kept.get(key))),
        put: (kept) => {
          const copy = structuredClone(kept);
          return changed(() => void browser.kept.set(kept.key, copy));
        },
        remove: (key) => changed(() => void browser.kept.delete(key)),
      },
      locks,
      server: {
        write: (write, hurry) => {
          const owner = owners.get(`note:${write.id}`);
          if (hurry && owner && owner !== this && browser.tabs.includes(owner)) browser.problems.push("a hidden page sent while another tab did");
          return this.#send(write, hurry);
        },
        read: async (id) => {
          this.reading.add(id);
          await sleep(20);
          const answer = browser.weather() === "good" ? browser.server.read(id) : ({ error: "offline" } as const);
          return step(browser.readTime(), () => (this.reading.delete(id), answer));
        },
      },
      onWritten: ({ key }, { id, outcome }) => {
        browser.known.add(id);
        if (outcome === "conflict") browser.onCopy(key);
      },
      tell: (id, note) => {
        for (const tab of browser.tabs) if (tab !== this) setTimeout(() => tab.alive && tab.outbox.heard(id, structuredClone(note)));
      },
    });
  }

  async #send(write: Write, hurry: boolean): Promise<Written | Failure> {
    if (!this.alive) return never;
    const known = [...this.browser.kept.values()].some((kept) => kept.sending?.save === write.save);
    if (!known && !hurry && this.browser.storeWorks && !this.browser.storeHangs) this.browser.problems.push("the browser does not know this request yet");
    const { flying } = this.browser;
    if (write.id && !hurry && flying.has(write.id)) this.browser.problems.push("two requests for one note at the same time");
    const counts = !!write.id && !hurry;
    if (counts) for (const set of [flying, this.flying]) set.add(write.id!);
    const weather = this.browser.weather();
    // The request has left. It arrives also when the tab ends now.
    await sleep(40);
    const answer: Written | Failure =
      weather === "good" || weather === "answer lost" ? this.browser.server.write(structuredClone(write)) : { error: weather };
    if (this.alive) await sleep(40);
    if (!this.alive) return never;
    if (counts) for (const set of [flying, this.flying]) set.delete(write.id!);
    return weather === "answer lost" ? { error: "offline" } : answer;
  }
}
