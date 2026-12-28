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
  /** When the last word was typed, to be told. */
  at: number;
  /** Goes up with each draft that a window makes, so that the newest is known without a clock. */
  count: number;
}

export interface Read {
  drafts: Draft[];
  /** If not, there may be more, which could not be read just now. */
  isAll: boolean;
}

export interface Drafts {
  put: (draft: Draft) => Promise<void>;
  /**
   * For a page that is closing, where the other way may not come to its end: it is kept when this
   * returns true. Whichever of the two is newer counts.
   */
  putNow: (draft: Draft) => boolean;
  /** But not a newer one than `count`, which another window may have put there meanwhile. */
  remove: (id: string, count: number) => Promise<void>;
  /** In one step, so that the words are never in neither place. The old one goes as in remove(). */
  replace: (old: Draft, draft: Draft) => Promise<void>;
  of: (user: string) => Promise<Read>;
}

/** One that a page made before there was a count is the oldest, and must still be found. */
const counted = (draft: Omit<Draft, "count"> & { count?: number }): Draft => ({
  ...draft,
  count: draft.count ?? 0,
});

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
  put(draft: Draft): boolean {
    try {
      localStorage.setItem(LAST + draft.id, JSON.stringify(draft));
      return true;
    } catch {
      return false; // blocked, or full
    }
  },
  /** Only what the draft has too: it may have taken its time, and newer words have come since. */
  removeUpTo(id: string, count: number): void {
    const last = lastWords.get(LAST + id);
    if (last !== null && last.count <= count) lastWords.remove(id);
  },
  remove(id: string): void {
    try {
      localStorage.removeItem(LAST + id);
    } catch {
      // Then nothing was put there either.
    }
  },
  /** Null too if it cannot be read, which must not hide the others. */
  get(key: string): Draft | null {
    try {
      const found = JSON.parse(localStorage.getItem(key) ?? "null") as Draft | null;
      return found === null ? null : counted(found);
    } catch {
      return null;
    }
  },
  of(user: string): Draft[] {
    let keys: string[] = [];
    try {
      keys = Object.keys(localStorage).filter((key) => key.startsWith(LAST));
    } catch {
      // Then there are none.
    }
    return keys.flatMap((key) => lastWords.get(key) ?? []).filter((draft) => draft.user === user);
  },
};

/** Of each draft the newest there is. */
export function newest(...found: Draft[][]): Draft[] {
  const all = new Map<string, Draft>();
  for (const draft of found.flat())
    if (draft.count > (all.get(draft.id)?.count ?? -1)) all.set(draft.id, draft);
  return [...all.values()];
}

function removeUpTo(store: IDBObjectStore, id: string, count: number): void {
  const asked = store.get(id);
  asked.onsuccess = () => {
    const there = asked.result as Draft | undefined;
    if (there !== undefined && counted(there).count <= count) store.delete(id);
  };
}

/** In IndexedDB. Every change fails where there is none, and works again once there is. */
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
  const change = async (
    work: (store: IDBObjectStore) => void,
    readsFirst = false,
  ): Promise<void> => {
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
      if (!readsFirst) changing.commit();
    });
  };

  const read = (user: string) =>
    inTime(
      open().then(
        (db) =>
          new Promise<Draft[]>((resolve, reject) => {
            const asked = db.transaction(STORE).objectStore(STORE).index("user").getAll(user);
            asked.onsuccess = () => {
              resolve((asked.result as Draft[]).map(counted));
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
      lastWords.removeUpTo(draft.id, draft.count);
    },
    putNow: (draft) => lastWords.put(draft),
    async remove(id, count) {
      lastWords.removeUpTo(id, count);
      await inTime(
        change((store) => {
          removeUpTo(store, id, count);
        }, true),
      );
    },
    async replace(old, draft) {
      await inTime(
        change((store) => {
          store.put(draft);
          removeUpTo(store, old.id, old.count);
        }, true),
      );
      lastWords.removeUpTo(old.id, old.count);
    },
    async of(user) {
      const last = lastWords.of(user);
      try {
        return { drafts: newest(await read(user), last), isAll: true };
      } catch {
        return { drafts: last, isAll: false };
      }
    },
  };
}

/** The drafts, and what the browser did not take, which is then in this window and nowhere else. */
export interface Keeper extends Omit<Drafts, "of"> {
  look: (user: string) => Promise<Read>;
  /** A step on the way to the end of a draft. If it fails, the one before it does as well. */
  update: (draft: Draft) => Promise<void>;
  /** Whether the storage did not take it. */
  isOnlyHere: (id: string) => boolean;
  /** Those, and any that are on their way to the storage. */
  onlyHere: (user: string) => Draft[];
  /**
   * Tries once more to put them in the storage, whoever wrote them, but not these, which their
   * desks look after.
   */
  keepAgain: (except: ReadonlySet<string>) => Promise<void>;
}

/** `memory` is the window's, and outlives the page's parts that come and go in it. */
export function createKeeper(drafts: Drafts, memory: Map<string, Draft>): Keeper {
  /** Those that the storage did not let go of. */
  const gone = new Map<string, number>();
  const isGone = ({ id, count }: Draft) => count <= (gone.get(id) ?? -1);
  /** Those that it did not take. The others in the memory are on their way there, or will be tried. */
  const refused = new Set<string>();
  const kept = async (draft: Draft, work: () => Promise<void>) => {
    memory.set(draft.id, draft);
    gone.delete(draft.id);
    try {
      await work();
    } catch (cause) {
      refused.add(draft.id);
      throw cause;
    }
    if (memory.get(draft.id) !== draft) return;
    memory.delete(draft.id);
    refused.delete(draft.id);
  };
  const put = (draft: Draft) => kept(draft, () => drafts.put(draft));
  const remove = async (id: string, count: number) => {
    if ((memory.get(id)?.count ?? Infinity) <= count) memory.delete(id);
    gone.set(id, count);
    await drafts.remove(id, count);
    if (gone.get(id) === count) gone.delete(id);
  };
  const onlyHere = (user: string) => [...memory.values()].filter((draft) => draft.user === user);
  return {
    put,
    remove,
    onlyHere,
    putNow: (draft) => drafts.putNow(draft),
    update: (draft) => (memory.has(draft.id) ? put(draft) : drafts.put(draft)),
    replace(old, draft) {
      if ((memory.get(old.id)?.count ?? Infinity) <= old.count) memory.delete(old.id);
      return kept(draft, () => drafts.replace(old, draft));
    },
    async look(user) {
      const { drafts: stored, isAll } = await drafts.of(user);
      for (const draft of stored)
        if (isGone(draft)) remove(draft.id, draft.count).catch(() => undefined);
      const there = stored.filter((draft) => !isGone(draft));
      return { drafts: newest(there, onlyHere(user)), isAll };
    },
    isOnlyHere: (id) => memory.has(id) && refused.has(id),
    async keepAgain(except) {
      const left = [...memory.values()].filter(({ id }) => !except.has(id));
      await Promise.all(left.map((draft) => put(draft).catch(() => undefined)));
    },
  };
}

/** Keeps them only as long as the page. For the tests. */
export function memoryDrafts() {
  const all = new Map<string, Draft>();
  const last = new Map<string, Draft>();
  const drafts: Drafts = {
    put(draft) {
      all.set(draft.id, structuredClone(draft));
      if ((last.get(draft.id)?.count ?? Infinity) <= draft.count) last.delete(draft.id);
      return Promise.resolve();
    },
    putNow(draft) {
      last.set(draft.id, structuredClone(draft));
      return true;
    },
    remove(id, count) {
      for (const kept of [last, all])
        if ((kept.get(id)?.count ?? Infinity) <= count) kept.delete(id);
      return Promise.resolve();
    },
    replace: (old, draft) => drafts.put(draft).then(() => drafts.remove(old.id, old.count)),
    of(user) {
      const found = newest([...all.values()], [...last.values()]);
      const theirs = found.filter((one) => one.user === user).map((one) => structuredClone(one));
      return Promise.resolve({ drafts: theirs, isAll: true });
    },
  };
  return { ...drafts, all, last };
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
