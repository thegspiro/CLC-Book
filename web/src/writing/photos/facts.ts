/**
 * What the library says of the photos that a text shows. It is not in the text, so it is read
 * beside it, and again for as long as one is still being prepared.
 */

import { ApiError, api } from "../../api";
import type { Caption } from "./shape";

/** As `GET /pieces/{id}/photos` and `GET /photos/{id}` give it. */
export interface KnownPhoto {
  caption: Caption;
  credit: string;
  /** Null until it was read. */
  width: number | null;
  height: number | null;
  state: "waits" | "ready" | "faulty";
  removed: boolean;
  /** Which file it has now, for the address of its picture. */
  file: string;
}

export interface PhotoFacts {
  /** "none" if there is no such photo, and null if that is not known yet. */
  of: (id: number) => KnownPhoto | "none" | null;
  /** Reads it if it is not known. */
  want: (id: number) => void;
  /** Reads it again in a while, as it is not ready or did not come. */
  again: (id: number) => void;
  /** What someone else has read of it. */
  put: (id: number, known: KnownPhoto) => void;
  /** Calls it after every change, until the answer is called. */
  watch: (tell: () => void) => () => void;
}

export const largeOf = (id: number, { file }: Pick<KnownPhoto, "file">) =>
  `/api/photos/${id}/file/large?file=${file}`;
/** For where it is not known which file it has. The browser then asks each time. */
export const smallOf = (id: number) => `/api/photos/${id}/file/small`;

const FIRST_MS = 2_000;
const LONGEST_MS = 60_000;
/** So many are asked for at once, of those that the server does not know this text to show. */
const AT_ONCE = 4;

const knownOf = (one: KnownPhoto): KnownPhoto => {
  const { caption, credit, width, height, state, removed, file } = one;
  return { caption, credit, width, height, state, removed, file };
};

export function photoFacts(piece: number) {
  const known = new Map<number, KnownPhoto | "none">();
  const watchers = new Set<() => void>();
  /** Those to be read in the next round. */
  const wanted = new Set<number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = Infinity;
  let pause = FIRST_MS;
  let running: Promise<void> | null = null;

  const readOne = async (id: number, found: Map<number, KnownPhoto | "none">) => {
    try {
      found.set(id, knownOf(await api.get<KnownPhoto>(`/photos/${id}`)));
    } catch (cause) {
      if (!(cause instanceof ApiError && cause.status === 404)) throw cause;
      found.set(id, "none");
    }
  };
  const read = async (ids: number[]) => {
    const found = new Map<number, KnownPhoto | "none">();
    try {
      const shown = await api.get<(KnownPhoto & { photo_id: number })[]>(`/pieces/${piece}/photos`);
      for (const one of shown) found.set(one.photo_id, knownOf(one));
      // Put in since the text was saved, or shown by an earlier version of it.
      const rest = ids.filter((id) => !found.has(id));
      while (rest.length > 0)
        await Promise.all(rest.splice(0, AT_ONCE).map((id) => readOne(id, found)));
    } catch {
      // The places say that it is not here, and it is tried again.
    }
    for (const [id, one] of found) known.set(id, one);
    for (const id of ids) if (!found.has(id)) wanted.add(id);
    for (const tell of [...watchers]) tell();
  };
  const round = (): Promise<void> => {
    if (running !== null) return running;
    clearTimeout(timer);
    due = Infinity;
    const ids = [...wanted];
    wanted.clear();
    running = read(ids).finally(() => {
      running = null;
      // Those that did not come, are not ready, or were asked for while that was on its way.
      if (wanted.size > 0) plan(pause);
      else pause = FIRST_MS;
    });
    return running;
  };
  const plan = (ms: number) => {
    const at = Date.now() + ms;
    if (at >= due) return;
    clearTimeout(timer);
    due = at;
    timer = setTimeout(() => {
      due = Infinity;
      // Longer each time, as a long row of photos may be waiting to be prepared.
      if (ms > 0) pause = Math.min(pause * 1.5, LONGEST_MS);
      if (watchers.size > 0) void round();
    }, ms);
  };

  const facts: PhotoFacts = {
    of: (id) => known.get(id) ?? null,
    want: (id) => {
      if (known.has(id)) return;
      wanted.add(id);
      plan(0);
    },
    again: (id) => {
      wanted.add(id);
      plan(pause);
    },
    put: (id, one) => {
      known.set(id, knownOf(one));
      for (const tell of [...watchers]) tell();
    },
    watch: (tell) => {
      watchers.add(tell);
      return () => {
        watchers.delete(tell);
        if (watchers.size > 0) return;
        clearTimeout(timer);
        due = Infinity;
      };
    },
  };
  return {
    ...facts,
    /** Reads all of them now, as before a text is shown. */
    read: (ids: readonly number[]) => {
      for (const id of ids) wanted.add(id);
      return round();
    },
    /** For whoever comes back to the page, or is connected again. */
    refresh: () => {
      if (watchers.size === 0) return;
      for (const id of known.keys()) wanted.add(id);
      pause = FIRST_MS;
      if (wanted.size > 0) void round();
    },
  };
}
export type AllFacts = ReturnType<typeof photoFacts>;
