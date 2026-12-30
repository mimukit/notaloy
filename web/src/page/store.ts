// Where the browser keeps unsent text, and how its tabs keep out of each other's way.
import type { Kept, Locks, Store } from "./outbox.ts";

const TABLE = "unsent";
/** A phone can stop a hidden tab while it has a lock. */
const LOCK_LIMIT = 5_000;

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function connect(): Promise<IDBDatabase> {
  const request = indexedDB.open("notaloy", 1);
  request.onupgradeneeded = () => void request.result.createObjectStore(TABLE, { keyPath: "key" });
  return done(request);
}

export function openStore(): Store {
  let database: Promise<IDBDatabase> | null = null;
  async function use<T>(mode: IDBTransactionMode, work: (table: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    try {
      const transaction = (await (database ??= connect())).transaction(TABLE, mode);
      const finished = new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
      });
      const [result] = await Promise.all([done(work(transaction.objectStore(TABLE))), finished]);
      return result;
    } catch (error) {
      // The browser may have closed the connection. The next call opens a new one.
      void database?.then((old) => old.close()).catch(() => {});
      database = null;
      throw error;
    }
  }
  return {
    keys: async () => (await use("readonly", (table) => table.getAllKeys())) as string[],
    get: (key) => use<Kept | undefined>("readonly", (table) => table.get(key)),
    put: async (kept) => void (await use("readwrite", (table) => table.put(kept))),
    remove: (key) => use("readwrite", (table) => table.delete(key)),
  };
}

export const tabLocks: Locks = {
  take: (name) =>
    new Promise((resolve, reject) => {
      navigator.locks
        .request(name, { ifAvailable: true }, (lock) => {
          if (!lock) return resolve(null);
          return new Promise<void>((open) => resolve(open));
        })
        .catch(reject);
    }),
  async during(name, work) {
    let started = false;
    const start = () => {
      started = true;
      return work();
    };
    try {
      return await navigator.locks.request(name, { signal: AbortSignal.timeout(LOCK_LIMIT) }, start);
    } catch (error) {
      if (started) throw error;
      return start();
    }
  },
};
