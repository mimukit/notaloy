// Listens to the server, so that the page learns of each change at once. It knows only the IDs and versions of notes.
// `README.md` describes the rules under "Live updates".
import { type Changes, checkOf, LOGIN_ENDED, type News, PING, PONG, TIME_IS_UP } from "../shared/api.ts";
import type { Failure } from "./outbox.ts";

/** The part of a WebSocket that this file needs. */
export type Socket = Pick<WebSocket, "send" | "close" | "onmessage" | "onclose">;

const FIRST_PAUSE = 1_000;
const LONGEST_PAUSE = 5 * 60_000;
/** A connection that ends sooner counts as a failure, so that the pauses grow. */
const STEADY = 30_000;
const PING_EVERY = 60_000;
const ANSWER_LIMIT = 10_000;
/** A page that is hidden for longer closes its connection. */
const HIDDEN_LIMIT = 60_000;

interface Parts {
  connect: () => Socket;
  changes: (since: number) => Promise<Changes | Failure>;
  /** A note has this version now. */
  onNews: (id: string, version: number) => void;
  /** The connection is there, and `versions` has every note of the server. Anything may have changed since the last time. */
  onCaughtUp: () => void;
  /** Somebody ended the login of this page. */
  onLoginEnded: () => void;
}

export class Live {
  /** The version of each note on the server, also of the deleted ones. */
  readonly versions = new Map<string, number>();
  readonly #parts: Parts;
  #number = 0;
  #socket: Socket | null = null;
  /** What the server said while the page still caught up */
  #waiting: News[] | null = null;
  #since = 0;
  #failures = 0;
  /** Nobody looks at the page, or the device has no connection. */
  #asleep = true;
  /** The next try or the next ping */
  #next: ReturnType<typeof setTimeout> | undefined;
  /** Ends a connection that does not answer */
  #late: ReturnType<typeof setTimeout> | undefined;
  #hidden: ReturnType<typeof setTimeout> | undefined;

  constructor(parts: Parts) {
    this.#parts = parts;
  }

  /** The user looks at the page, or the device has a connection again. */
  wake(): void {
    this.#asleep = false;
    clearTimeout(this.#hidden);
    // After a sleep of the device, a connection can look open and be gone.
    if (this.#socket) this.#ping();
    else this.#open();
  }

  hide(): void {
    this.#asleep = true;
    clearTimeout(this.#hidden);
    this.#hidden = setTimeout(() => this.stop(), HIDDEN_LIMIT);
  }

  /** Closes the connection until `wake`. */
  stop(): void {
    this.#asleep = true;
    this.#end();
  }

  #open(): void {
    clearTimeout(this.#next);
    const socket = this.#parts.connect();
    this.#socket = socket;
    this.#waiting = [];
    this.#since = Date.now();
    this.#expectAnswer();
    socket.onclose = ({ code }) => {
      if (this.#socket !== socket) return;
      if (code !== LOGIN_ENDED) return this.#end(code);
      this.stop();
      this.#parts.onLoginEnded();
    };
    socket.onmessage = ({ data }) => {
      if (this.#socket !== socket) return;
      clearTimeout(this.#late);
      if (data === PONG) return;
      const news = JSON.parse(data as string) as News;
      if (news.type === "hello") void this.#catchUp(socket);
      else if (this.#waiting) this.#waiting.push(news);
      else {
        this.#learn(news);
        this.#parts.onNews(news.id, news.version);
      }
    };
  }

  #expectAnswer(): void {
    clearTimeout(this.#late);
    this.#late = setTimeout(() => this.#end(), ANSWER_LIMIT);
  }

  #ping(): void {
    // Until it has caught up, the connection has a time limit already.
    if (this.#waiting) return;
    this.#expectAnswer();
    this.#socket!.send(PING);
    clearTimeout(this.#next);
    this.#next = setTimeout(() => this.#ping(), PING_EVERY);
  }

  /** The connection is gone. Does not wait for the other side, which may never answer. */
  #end(code?: number): void {
    const socket = this.#socket;
    this.#socket = null;
    socket?.close();
    clearTimeout(this.#late);
    clearTimeout(this.#next);
    if (this.#asleep) return;
    if (Date.now() - this.#since >= STEADY) this.#failures = 0;
    const pause = code === TIME_IS_UP ? FIRST_PAUSE : Math.min(FIRST_PAUSE * 2 ** this.#failures++, LONGEST_PAUSE);
    // Not all pages at the same moment, when the server comes back
    this.#next = setTimeout(() => this.#open(), pause * (0.5 + Math.random() / 2));
  }

  async #catchUp(socket: Socket): Promise<void> {
    const ask = async (since: number): Promise<string | null> => {
      const answer = await this.#parts.changes(since);
      if (this.#socket !== socket) return null;
      if ("error" in answer) {
        this.#end();
        return null;
      }
      if (answer.full) this.versions.clear();
      for (const { id, version } of answer.notes) this.versions.set(id, version);
      for (const id of answer.removed) this.versions.delete(id);
      this.#number = answer.number;
      return answer.check;
    };
    const check = await ask(this.#number);
    if (check === null) return;
    // After an emergency restore of the server, an old number can look right.
    const mine = await checkOf([...this.versions].map(([id, version]) => ({ id, version })));
    if (this.#socket !== socket || (mine !== check && (await ask(0)) === null)) return;
    for (const news of this.#waiting!) this.#learn(news);
    this.#waiting = null;
    this.#ping();
    this.#parts.onCaughtUp();
  }

  #learn(news: News): void {
    // It can be older than the answer to `changes`.
    if (news.type === "hello" || news.version <= this.#number) return;
    this.#number = news.version;
    if (news.removed) this.versions.delete(news.id);
    else this.versions.set(news.id, news.version);
  }
}
