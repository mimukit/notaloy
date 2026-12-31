// Stores what the built-in login needs: the browsers that are signed in, the tokens of programs, and the wrong passwords.
import type { LoginEntry } from "../shared/api";
import type { Visitor } from "./login";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** How long a browser stays signed in. */
const MONTH = 30 * 24 * HOUR;

/**
 * Each wrong password costs its sender some time. Nothing happens while the sum is small. After `free` wrong passwords
 * the sender must wait until the oldest one is paid. A wrong password during that time is not looked at and costs nothing,
 * so nobody can make the wait longer than `cost`.
 */
interface Limit {
  free: number;
  cost: number;
}
const ONE_SENDER: Limit = { free: 5, cost: 3 * MINUTE };
/** Over all addresses. An attacker can keep it full, so it slows a sign-in down and never closes it for long. */
const ALL_SENDERS: Limit = { free: 100, cost: 10 * SECOND };
const ALL = "all";

/** The most that Workers allow. It runs only after a right password. */
const ROUNDS = 100_000;

export class Logins {
  readonly #storage: DurableObjectStorage;
  /** When the next row must go. In memory, so that the alarm does not read these tables for nothing. */
  due: number | null = null;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  /** Finds the next row that must go. */
  start(): void {
    this.due = this.#rows<{ due: number | null }>("SELECT min(due) AS due FROM (SELECT min(ends_at) AS due FROM logins UNION ALL SELECT min(paid_at) + ? FROM wrong_passwords)", HOUR)[0]!.due;
  }

  /** Reads one row. It writes one too, at most once an hour. */
  find(hash: string, kind: Visitor["kind"], now: number): Visitor | null {
    const row = this.#rows<{ id: string; name: string; until: number | null; usedAt: number }>(
      "SELECT id, name, ends_at AS until, used_at AS usedAt FROM logins WHERE hash = ? AND kind = ?",
      hash,
      kind,
    )[0];
    if (!row || (row.until !== null && row.until <= now)) return null;
    if (now - row.usedAt >= HOUR) this.#rows("UPDATE logins SET used_at = ? WHERE hash = ?", now, hash);
    const { id, name } = row;
    return { kind, name, until: row.until ?? Infinity, hash, ...(kind === "person" && { session: id }) };
  }

  /** Whether a session is still there. For a WebSocket, which opens a moment after the login check. */
  has(id: string): boolean {
    return this.#rows("SELECT id FROM logins WHERE id = ?", id).length > 0;
  }

  /** Whether a login that passed the check a moment ago is still good. It reads one row, and none with Cloudflare Access. */
  holds({ hash, until }: Visitor, now: number): boolean {
    return until > now && (hash === undefined || this.#rows("SELECT id FROM logins WHERE hash = ?", hash).length > 0);
  }

  /**
   * How long this sender must wait, in milliseconds. A wrong password counts here before this function returns, so many
   * passwords at the same time cannot pass the limit together.
   */
  check(isRight: boolean, sender: string, now: number): number {
    const limits: [string, Limit][] = [[sender, ONE_SENDER], [ALL, ALL_SENDERS]];
    const paid = limits.map(([who]) => Math.max(now, this.#rows<{ at: number }>("SELECT paid_at AS at FROM wrong_passwords WHERE sender = ?", who)[0]?.at ?? 0));
    const wait = Math.max(...limits.map(([, { free, cost }], i) => paid[i]! - (free - 1) * cost - now));
    if (wait > 0) return wait;
    if (isRight) this.#rows("DELETE FROM wrong_passwords WHERE sender = ?", sender);
    else {
      this.clean(now);
      limits.forEach(([who, { cost }], i) => {
        this.#rows("INSERT INTO wrong_passwords VALUES (?1, ?2) ON CONFLICT DO UPDATE SET paid_at = ?2", who, paid[i]! + cost);
        // One alarm removes many of them.
        this.#dueAt(paid[i]! + cost + HOUR);
      });
    }
    return 0;
  }

  /** Adds a browser. When the password is a new one, everything that the old one opened goes away. Gives the IDs that ended. */
  async signIn(password: string, hash: string, name: string, now: number): Promise<string[]> {
    const { kv } = this.#storage;
    const read = () => kv.get<{ salt: Uint8Array<ArrayBuffer>; mark: string }>("password");
    const known = read();
    const salt = known?.salt ?? crypto.getRandomValues(new Uint8Array(16));
    const mark = await markOf(password, salt);
    // Another browser was first with a new password. Without a new start, this one would end its session.
    if (read()?.mark !== known?.mark) return this.signIn(password, hash, name, now);
    const ended = known?.mark === mark ? [] : this.end("SELECT id FROM logins");
    if (known?.mark !== mark) kv.put("password", { salt, mark });
    this.#add(hash, "person", name, now, now + MONTH);
    this.#dueAt(now + MONTH);
    return ended;
  }

  addToken(hash: string, name: string, now: number): string {
    return this.#add(hash, "device", name, now, null);
  }

  list(now: number): LoginEntry[] {
    return this.#rows(
      "SELECT id, kind, name, created_at AS createdAt, used_at AS usedAt FROM logins WHERE ends_at IS NULL OR ends_at > ? ORDER BY used_at DESC, created_at DESC",
      now,
    );
  }

  /** Removes the logins whose IDs this query finds, and gives those that were there. */
  end(ids: "SELECT id FROM logins" | "SELECT id FROM logins WHERE kind = 'person'" | "SELECT ?", ...values: string[]): string[] {
    return this.#rows<{ id: string }>(`DELETE FROM logins WHERE id IN (${ids}) RETURNING id`, ...values).map(({ id }) => id);
  }

  /** Removes what is over. */
  clean(now: number): void {
    if (this.due === null || this.due > now) return;
    this.#rows("DELETE FROM logins WHERE ends_at <= ?", now);
    this.#rows("DELETE FROM wrong_passwords WHERE paid_at <= ?", now);
    this.start();
  }

  #add(hash: string, kind: Visitor["kind"], name: string, now: number, until: number | null): string {
    const id = crypto.randomUUID();
    this.#rows("INSERT INTO logins (hash, id, kind, name, created_at, used_at, ends_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)", hash, id, kind, name, now, until);
    return id;
  }

  #dueAt(time: number): void {
    this.due = Math.min(this.due ?? Infinity, time);
  }

  #rows<T extends object = object>(query: string, ...values: (string | number | null)[]): T[] {
    return this.#storage.sql.exec(query, ...values).toArray() as unknown as T[];
  }
}

/** Says only whether the password is still the same. It is slow, so that a stolen database does not give the password away. */
async function markOf(password: string, salt: Uint8Array<ArrayBuffer>): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ROUNDS }, key, 256);
  return btoa(String.fromCharCode(...new Uint8Array(bits)));
}
