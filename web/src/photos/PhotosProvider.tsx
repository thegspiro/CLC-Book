/** The library of photos, and those that are on their way into it. */

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { ApiError } from "../api";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { uploadsFor } from "../uploads/queue";
import { useOnce } from "../useOnce";
import { browser } from "../writing/browser";
import { photoDrafts } from "./drafts";
import { PhotosSending } from "./incoming";
import type { Filter } from "./search";
import { PhotosSaving } from "./saving";
import { photosServer, type PhotosServer } from "./server";
import type { Content, Fill, OtherFile, Photo, Revised, Short } from "./types";
import { shortOf } from "./words";

export interface Narrowed {
  words: string;
  filter: Filter;
}
export const notNarrowed: Narrowed = { words: "", filter: "all" };

/** What was done last, and what it can be undone with: the photo that was removed, or those that
 * were filled in. */
interface News {
  words: string;
  undo?: number | Revised[];
}

interface Shared {
  /** All of them, also those that were removed, the newest first. Null until they are read. */
  photos: Short[] | null;
  /** The code of what went wrong with reading them. */
  error: string | null;
  busy: boolean;
  /** Answers with them as they are now, or with null if they cannot be read. */
  reload: () => Promise<Short[] | null>;
  /** The same for a picture that did not come: once for all of them that ask within some seconds. */
  reloadSoon: () => void;
  /** All that is known of those that were opened. */
  whole: ReadonlyMap<number, Photo>;
  /** Reads all of one. Throws an ApiError if it cannot be read. */
  open: (id: number) => Promise<Photo>;
  // Each of these throws an ApiError if it is not done.
  save: (id: number, revision: number, content: Content) => Promise<Photo>;
  remove: (id: number) => Promise<Photo>;
  putBack: (id: number) => Promise<Photo>;
  tryAgain: (id: number) => Promise<Photo>;
  /** Writes the same about many. Answers with those that are another by it. */
  fill: (fill: Fill) => Promise<Revised[]>;
  /** Answers with how many are as before, and how many someone has changed since. */
  unfill: (photos: Revised[]) => Promise<{ back: number; left: number }>;
  /** Gives it another file, and what is written about it stays. */
  useFile: (id: number, file: OtherFile, agreed: boolean) => Promise<Photo>;
  server: PhotosServer;
  sending: PhotosSending;
  /** Captions that are saved while the next one is written. */
  saving: PhotosSaving;
  /** What the wall was narrowed to, for whoever comes back to it. */
  narrowed: Narrowed;
  narrow: (to: Narrowed) => void;
  /** The photos on the wall as it was last seen, for the way from one to the next. */
  onWall: RefObject<readonly number[] | null>;
  news: News | null;
  tell: (news: News | null) => void;
}

const Context = createContext<Shared | null>(null);

const isAlike = (one: object | undefined, other: object) =>
  one !== undefined && JSON.stringify(one) === JSON.stringify(other);

/** How long the list is not read again because of pictures that did not come. */
const APART_MS = 10_000;

/** Before the window closes over words that are nowhere else, on every page. */
const askToStay = (event: BeforeUnloadEvent) => {
  if (photoDrafts.isOnlyHere()) event.preventDefault();
};

/** Those that are the same stay the same objects, so that the wall draws only what is new. */
function renewed(before: Short[] | null, now: Short[]): Short[] {
  const known = new Map(before?.map((one) => [one.id, one]));
  const next = now.map((one) => {
    const old = known.get(one.id);
    return old !== undefined && isAlike(old, one) ? old : one;
  });
  const isAll = before?.length === next.length && next.every((one, at) => one === before[at]);
  return isAll ? before : next;
}

/** With this photo as it is now, at its place: the newest first. */
function withOne(all: Short[] | null, photo: Photo): Short[] | null {
  if (all === null) return null;
  const row = shortOf(photo);
  if (all.some(({ id }) => id === row.id)) return all.map((one) => (one.id === row.id ? row : one));
  return [...all, row].sort((a, b) => b.id - a.id);
}

export function PhotosProvider({ children }: { children: ReactNode }) {
  const { user_key } = useMe();
  const { state: session, ended, hold } = useSession();
  const [server] = useState(() => photosServer(user_key));
  const [photos, setPhotos] = useState<Short[] | null>(null);
  const [whole, setWhole] = useState<ReadonlyMap<number, Photo>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [narrowed, narrow] = useState(notNarrowed);
  const onWall = useRef<readonly number[] | null>(null);
  const [news, tell] = useState<News | null>(null);
  const reading = useRef<Promise<Short[] | null> | null>(null);
  // How many changes were sent or answered. An answer to reading from before one is too old.
  const changes = useRef(0);

  const put = (photo: Photo) => {
    setPhotos((all) => withOne(all, photo));
    setWhole((all) =>
      isAlike(all.get(photo.id), photo) ? all : new Map(all).set(photo.id, photo),
    );
  };
  const read = async (): Promise<Short[] | null> => {
    setBusy(true);
    try {
      let asked: number;
      let now: Short[];
      do {
        asked = changes.current;
        ({ photos: now } = await server.list());
      } while (asked !== changes.current);
      const latest = now;
      setPhotos((before) => renewed(before, latest));
      setError(null);
      return latest;
    } catch (cause) {
      const code = codeOf(cause);
      if (isEnded(code)) ended(code);
      else setError(code);
      return null;
    } finally {
      setBusy(false);
      reading.current = null;
    }
  };
  const reload = () => (reading.current ??= read());
  const soon = useRef<{ last: number; timer?: ReturnType<typeof setTimeout> }>({ last: 0 });
  const reloadSoon = () => {
    const { last, timer } = soon.current;
    if (timer !== undefined) return;
    const next = setTimeout(
      () => {
        soon.current = { last: Date.now() };
        void latest.current.reload();
      },
      Math.max(0, last + APART_MS - Date.now()),
    );
    soon.current = { last, timer: next };
  };
  useEffect(
    () => () => {
      clearTimeout(soon.current.timer);
      soon.current = { last: 0 };
    },
    [],
  );
  const during = async <T,>(work: Promise<T>): Promise<T> => {
    changes.current += 1;
    try {
      return await work;
    } finally {
      changes.current += 1;
    }
  };
  /** The same for one photo: reading another is not too old by it. */
  const touched = useRef(new Map<number, number>());
  const touch = (id: number) => touched.current.set(id, (touched.current.get(id) ?? 0) + 1);
  const change = async (id: number, work: Promise<Photo>): Promise<Photo> => {
    touch(id);
    try {
      return await during(
        work.then((answer) => {
          put(answer);
          return answer;
        }),
      );
    } finally {
      touch(id);
    }
  };
  const open = async (id: number): Promise<Photo> => {
    let asked: number | undefined;
    let photo: Photo;
    do {
      asked = touched.current.get(id);
      photo = await server.read(id);
    } while (asked !== touched.current.get(id));
    put(photo);
    return photo;
  };
  const save = (id: number, revision: number, content: Content) =>
    change(id, server.save(id, revision, content));

  const latest = useRef({ put, ended, open, save, reload });
  useEffect(() => {
    latest.current = { put, ended, open, save, reload };
  });
  const [saving] = useState(
    () =>
      new PhotosSaving({
        user: user_key,
        locks: () => browser.locks(),
        open: (id) => latest.current.open(id),
        save: (...of) => latest.current.save(...of),
        onEnded: (code) => {
          latest.current.ended(code);
        },
      }),
  );
  useEffect(() => hold(saving.isBusy, { asksItself: true }), [hold, saving]);
  useEffect(() => {
    saving.start();
    const ask = (event: BeforeUnloadEvent) => {
      if (saving.isBusy() || saving.isOnlyHere()) event.preventDefault();
    };
    const stop = photoDrafts.onDropped(saving.look);
    window.addEventListener("storage", saving.look);
    window.addEventListener("beforeunload", ask);
    return () => {
      stop();
      window.removeEventListener("storage", saving.look);
      window.removeEventListener("beforeunload", ask);
      saving.end();
    };
  }, [saving]);
  const [sending] = useState(
    () =>
      new PhotosSending(uploadsFor(user_key), {
        make: server.add,
        onAdded: ({ photo }) => {
          changes.current += 1;
          latest.current.put(photo);
        },
        onEnded: (code) => {
          latest.current.ended(code);
        },
      }),
  );
  useEffect(
    () => hold(() => photoDrafts.isOnlyHere(user_key), { asksItself: true }),
    [hold, user_key],
  );
  useEffect(() => {
    window.addEventListener("beforeunload", askToStay); // and it stays there
  }, []);
  // The files are only in this window. "Sign out" asks about them: Layout.
  useEffect(() => hold(sending.isSending, { asksItself: true }), [hold, sending]);
  useEffect(() => {
    sending.start();
    const ask = (event: BeforeUnloadEvent) => {
      if (sending.isSending()) event.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => {
      window.removeEventListener("beforeunload", ask);
      sending.end();
    };
  }, [sending]);
  const isIn = session.status === "in" && session.expired === undefined;
  useEffect(() => {
    if (!isIn) return;
    sending.goOn();
    saving.goOn();
  }, [isIn, sending, saving]);

  const shared: Shared = {
    ...{
      photos,
      error,
      busy,
      reload,
      reloadSoon,
      whole,
      server,
      sending,
      narrowed,
      narrow,
      onWall,
      news,
      tell,
    },
    ...{ open, save, saving },
    remove: async (id) => {
      try {
        return await change(id, server.remove(id));
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 404) await reload();
        throw cause;
      }
    },
    putBack: (id) => change(id, server.putBack(id)),
    useFile: async (id, file, agreed) => {
      const photo = await change(id, server.useFile(id, file, agreed));
      await reload(); // another photo may be hidden by it, or back again
      return photo;
    },
    tryAgain: (id) => change(id, server.tryAgain(id)),
    // The list is read again after each, also when it was refused: then it is not what they are.
    fill: async (fill) => {
      try {
        return (await during(server.fill(fill))).photos;
      } finally {
        for (const { id } of fill.photos) touch(id);
        await reload();
      }
    },
    unfill: async (photos) => {
      const answer = await during(server.unfill(photos));
      for (const { id } of photos) touch(id);
      await reload();
      return { back: answer.photos.length, left: answer.left };
    },
  };
  return <Context value={shared}>{children}</Context>;
}

/**
 * The library, asked for anew whenever a screen that uses it opens. What is inside such a screen
 * asks for nothing: usePhotos(false). The server gives it only to those who may work in a chapter.
 */
export function usePhotos(isWanted = true): Shared {
  const shared = useContext(Context);
  if (shared === null) throw new Error("usePhotos needs a PhotosProvider");
  useOnce(shared.reload, isWanted);
  return shared;
}

/** What is on its way, also as it goes on. */
export function useSendingNow() {
  const { sending } = usePhotos(false);
  return useSyncExternalStore(sending.subscribe, sending.now);
}

/** The captions that the server does not have yet. */
export function useSavingNow() {
  const { saving } = usePhotos(false);
  return useSyncExternalStore(saving.subscribe, saving.now);
}

const never = () => false;

/** Whether words for a photo that could not be read yet are nowhere but in this window. */
export const useUnreadCaptions = (): (() => boolean) =>
  useContext(Context)?.saving.isOnlyHere ?? never;

/** Whether photos are on their way that signing out would throw away. */
export const useSendingPhotos = (): (() => boolean) =>
  useContext(Context)?.sending.isSending ?? never;

/** Soon enough to wait for, and seldom enough for a list of thousands. */
const LOOK_MS = { few: 4_000, many: 15_000 };
const FEW = 40;

/** Looks now and then whether those that wait have their pictures, for as long as it is shown. */
export function usePreparing(): void {
  const { photos, reload } = usePhotos(false);
  const waiting = photos?.filter(({ state, removed }) => state === "waits" && !removed).length ?? 0;
  const look = useRef(reload);
  useEffect(() => {
    look.current = reload;
  });
  const every = waiting === 0 ? null : waiting <= FEW ? LOOK_MS.few : LOOK_MS.many;
  useEffect(() => {
    if (every === null) return;
    const timer = setInterval(() => {
      if (!document.hidden) void look.current();
    }, every);
    return () => {
      clearInterval(timer);
    };
  }, [every]);
}
