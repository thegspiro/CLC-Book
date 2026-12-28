/**
 * Unsent words, kept in this browser until the server has confirmed them.
 *
 * Each window that writes in a piece has its own draft, so that two of them never write over each
 * other. A draft belongs to a person: nobody else who signs in here is shown it, and it is never
 * sent for them.
 *
 * What cannot be promised: a browser may clear this on its own. Safari does so after seven days
 * without a visit to the site, a private window when it closes, and any browser when the device is
 * out of room, unless it has agreed to keep it (see askToKeep).
 */

import type { Doc } from "./types";

export interface Draft {
  /** Of the window's work on this piece. Its lock tells whether that window is still there. */
  id: string;
  user: string;
  piece: number;
  title: string;
  /** What the window could save with. After it is gone, its last words can still go with it. */
  token: string;
  /** The server's revision that the words were written on. */
  base: number;
  text: Doc;
  /** An earlier text that was sent on `base` and never answered. It may have arrived. */
  sent: Doc | null;
  /** When the last word was typed. */
  at: number;
}

export interface Drafts {
  put: (draft: Draft) => Promise<void>;
  /**
   * For a page that is closing, where the other way may not come to its end: it is kept when this
   * returns. Whichever of the two is newer counts.
   */
  putNow: (draft: Draft) => void;
  remove: (id: string) => Promise<void>;
  /** In one step, so that the words are never in neither place. */
  replace: (id: string, draft: Draft) => Promise<void>;
  of: (user: string) => Promise<Draft[]>;
}

const NAME = "clc-book";
const STORE = "drafts";
/** Some browsers now and then never answer. */
const PATIENCE_MS = 5_000;

function inTime<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("the browser's storage does not answer"));
    }, PATIENCE_MS);
  });
  return Promise.race([work, late]).finally(() => {
    clearTimeout(timer);
  });
}

const LAST = "clc.last-words.";

// What is written here is written before the page goes, but there is only room for a few texts, and
// writing one holds up the page. So it is only for the last words.
const lastWords = {
  put(draft: Draft): void {
    try {
      localStorage.setItem(LAST + draft.id, JSON.stringify(draft));
    } catch {
      // Blocked, or full. What was kept until half a second ago has to do.
    }
  },
  remove(id: string): void {
    try {
      localStorage.removeItem(LAST + id);
    } catch {
      // Then nothing was put there either.
    }
  },
  all(): Draft[] {
    try {
      return Object.keys(localStorage)
        .filter((key) => key.startsWith(LAST))
        .map((key) => JSON.parse(localStorage.getItem(key) ?? "") as Draft);
    } catch {
      return [];
    }
  },
};

/** Of each draft the newest there is. */
function newest(kept: Draft[], last: Draft[]): Draft[] {
  const all = new Map(kept.map((draft) => [draft.id, draft]));
  for (const draft of last)
    if (draft.at > (all.get(draft.id)?.at ?? -Infinity)) all.set(draft.id, draft);
  return [...all.values()];
}

/** In IndexedDB. Every call fails where there is none, and works again once there is. */
export function browserDrafts(): Drafts {
  let opening: Promise<IDBDatabase> | null = null;

  const open = (): Promise<IDBDatabase> => {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const asked = indexedDB.open(NAME, 1); // throws, and so rejects, where there is none
      asked.onupgradeneeded = () => {
        asked.result.createObjectStore(STORE, { keyPath: "id" }).createIndex("user", "user");
      };
      asked.onerror = () => {
        reject(asked.error ?? new Error("not opened"));
      };
      asked.onsuccess = () => {
        const db = asked.result;
        db.onclose = () => (opening = null);
        // A newer page wants to change it. This one opens it anew for its next words.
        db.onversionchange = () => {
          db.close();
          opening = null;
        };
        resolve(db);
      };
    });
    opening.catch(() => (opening = null));
    return opening;
  };

  /** Settles when it is on the disk, so that a power cut does not take it either. */
  const change = async (work: (store: IDBObjectStore) => void): Promise<void> => {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      let changing: IDBTransaction;
      try {
        changing = db.transaction(STORE, "readwrite", { durability: "strict" });
      } catch (cause) {
        opening = null; // it was closed behind our back
        throw cause;
      }
      changing.oncomplete = () => {
        resolve();
      };
      changing.onabort = () => {
        reject(changing.error ?? new Error("not kept"));
      };
      work(changing.objectStore(STORE));
      // At once, and not when the page has the time: it may be about to close.
      changing.commit();
    });
  };

  const read = (user: string) =>
    inTime(
      open().then(
        (db) =>
          new Promise<Draft[]>((resolve, reject) => {
            const asked = db.transaction(STORE).objectStore(STORE).index("user").getAll(user);
            asked.onsuccess = () => {
              resolve(asked.result as Draft[]);
            };
            asked.onerror = () => {
              reject(asked.error ?? new Error("not read"));
            };
          }),
      ),
    );

  return {
    async put(draft) {
      await inTime(change((store) => void store.put(draft)));
      lastWords.remove(draft.id);
    },
    putNow(draft) {
      lastWords.put(draft);
    },
    async remove(id) {
      lastWords.remove(id);
      await inTime(change((store) => void store.delete(id)));
    },
    async replace(id, draft) {
      await inTime(
        change((store) => {
          store.put(draft);
          if (id !== draft.id) store.delete(id);
        }),
      );
      lastWords.remove(id);
    },
    async of(user) {
      const last = lastWords.all().filter((draft) => draft.user === user);
      try {
        return newest(await read(user), last);
      } catch (cause) {
        if (last.length > 0) return last;
        throw cause;
      }
    },
  };
}

/** Keeps them only as long as the page. For the tests. */
export function memoryDrafts(): Drafts & { all: Map<string, Draft> } {
  const all = new Map<string, Draft>();
  return {
    all,
    put: (draft) => Promise.resolve(void all.set(draft.id, structuredClone(draft))),
    putNow: (draft) => void all.set(draft.id, structuredClone(draft)),
    remove: (id) => Promise.resolve(void all.delete(id)),
    replace(id, draft) {
      all.delete(id);
      all.set(draft.id, structuredClone(draft));
      return Promise.resolve();
    },
    of: (user) =>
      Promise.resolve(
        [...all.values()].filter((one) => one.user === user).map((one) => structuredClone(one)),
      ),
  };
}

/** Asks the browser, once, not to clear this when it is short of room. Most decide by themselves. */
export async function askToKeep(): Promise<void> {
  const ASKED = "clc.asked-to-keep";
  try {
    if (localStorage.getItem(ASKED) !== null || (await navigator.storage.persisted())) return;
    localStorage.setItem(ASKED, "yes");
    await navigator.storage.persist();
  } catch {
    // An old browser, or storage is blocked. The words are kept as well as it goes.
  }
}

// --- comparing

const sorted = (_: string, value: unknown): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
    : value;

/** Whether two texts are the same. The server gives the parts of one back in another order. */
export const same = (one: Doc, other: Doc): boolean =>
  one === other || JSON.stringify(one, sorted) === JSON.stringify(other, sorted);
