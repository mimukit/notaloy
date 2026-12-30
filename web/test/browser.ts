// A small browser for the tests of the outbox: a server with the rules of notebook.ts, one store and the locks that all
// tabs share, and tabs that can crash. Everything takes some fake milliseconds.
import type { Written } from "../src/shared/api";
import { type Failure, type Kept, type Locks, Outbox, type Write } from "../src/page/outbox";

const sleep = (time: number) => new Promise<void>((done) => setTimeout(done, time));
const never = new Promise<never>(() => {});

export class FakeServer {
  readonly notes = new Map<string, { version: number; text: string; old: string[] }>();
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
    return { outcome: "saved", id, version: note.version };
  }

  #insert(text: string): Written {
    const id = `note-${++this.#number}`;
    this.notes.set(id, { version: this.#number, text, old: [] });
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
  tabs: Tab[] = [];

  tab(): Tab {
    const tab = new Tab(this, this.#locks);
    this.tabs.push(tab);
    return tab;
  }

  crash(tab: Tab): void {
    tab.alive = false;
    this.tabs = this.tabs.filter((other) => other !== tab);
    for (const [name, owner] of this.#locks) if (owner === tab) this.#locks.delete(name);
  }
}

export class Tab {
  alive = true;
  readonly outbox: Outbox;
  /** Requests on their way, for each note. There must never be two. */
  readonly #flying = new Set<string>();

  constructor(
    readonly browser: Browser,
    owners: Map<string, Tab>,
  ) {
    /** A dead tab gets no answer any more. */
    const step = async <T>(time: number, work: () => T): Promise<T> => {
      if (!this.alive) return never;
      await sleep(time);
      if (!this.alive) return never;
      return work();
    };
    const stored = <T>(work: () => T) =>
      step(3, () => {
        if (!browser.storeWorks) throw new Error("full");
        return work();
      });
    const locks: Locks = {
      take: (name) =>
        step(1, () => {
          if (owners.has(name)) return null;
          owners.set(name, this);
          return () => void owners.delete(name);
        }),
      during: async (name, work) => {
        while (await step(1, () => owners.has(name))) await sleep(5);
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
          return stored(() => void browser.kept.set(kept.key, copy));
        },
        remove: (key) => stored(() => void browser.kept.delete(key)),
      },
      locks,
      server: { write: (write, hurry) => this.#send(write, hurry) },
      onWritten: (_, { id }) => void browser.known.add(id),
    });
  }

  async #send(write: Write, hurry: boolean): Promise<Written | Failure> {
    if (!this.alive) return never;
    const known = [...this.browser.kept.values()].some((kept) => kept.sending?.save === write.save);
    if (!known && !hurry && this.browser.storeWorks) throw new Error("the browser does not know this request yet");
    if (write.id && this.#flying.has(write.id)) throw new Error("two requests for one note at the same time");
    if (write.id) this.#flying.add(write.id);
    const weather = this.browser.weather();
    // The request has left. It arrives also when the tab ends now.
    await sleep(40);
    const answer: Written | Failure =
      weather === "good" || weather === "answer lost" ? this.browser.server.write(structuredClone(write)) : { error: weather };
    if (this.alive) await sleep(40);
    if (!this.alive) return never;
    if (write.id) this.#flying.delete(write.id);
    return weather === "answer lost" ? { error: "offline" } : answer;
  }
}
