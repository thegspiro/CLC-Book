/** The passages that were kept of the recordings of a source, and what can be done with them. */

import { useCallback, useEffect, useRef, useState } from "react";
import { codeOf, isEnded, useSession } from "../session";
import { newId } from "../writing/ids";
import { useAttached } from "./AttachedProvider";
import type { AttachedServer } from "./server";
import type { Passage, Range } from "./types";

export interface Passages {
  /** With those that were removed, for whoever can put them back. Null until they are read. */
  all: Passage[] | null;
  error: string | null;
  again: () => void;
  /** Puts one that the server has answered with in its place. */
  put: (passage: Passage) => void;
  /** Only this of one: the answer to another change of it may come later than its own. */
  change: (id: number, what: Partial<Passage>) => void;
  server: AttachedServer | null;
  /** Keeps one, for the caller to put in its place. */
  add: (file: number, range: Range, noteOf?: number | null) => Promise<Passage>;
}

/** With null, nothing is asked for. */
export function usePassages(source: number | null): Passages {
  const server = useAttached()?.server ?? null;
  const { ended } = useSession();
  const [all, setAll] = useState<Passage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  /** Those that were changed while all of them are read. What is read of them may be older. */
  const changed = useRef(new Set<number>());
  useEffect(() => {
    if (server === null || source === null) return;
    let isWanted = true;
    changed.current.clear();
    server.passages(source).then(
      (found) => {
        if (!isWanted) return;
        const newer = new Set(changed.current);
        setAll((now) => [
          ...found.filter(({ id }) => !newer.has(id)),
          ...(now ?? []).filter(({ id }) => newer.has(id)),
        ]);
        setError(null);
      },
      (cause: unknown) => {
        if (!isWanted) return;
        const code = codeOf(cause);
        if (isEnded(code)) ended(code);
        else setError(code);
      },
    );
    return () => {
      isWanted = false;
    };
    // `ended` is another one at each render.
  }, [server, source, turn]);
  const again = useCallback(() => {
    setTurn((now) => now + 1);
  }, []);
  const put = useCallback((passage: Passage) => {
    changed.current.add(passage.id);
    setAll((now) => [...(now ?? []).filter(({ id }) => id !== passage.id), passage]);
  }, []);
  const change = useCallback((id: number, what: Partial<Passage>) => {
    changed.current.add(id);
    setAll((now) => now && now.map((one) => (one.id === id ? { ...one, ...what } : one)));
  }, []);
  return {
    ...{ all, error, put, change, again, server },
    add: async (file, range, noteOf = null) => {
      if (server === null) throw new Error("nobody is told of the recordings");
      return server.addPassage({
        ...{ key: newId(), file_id: file, note_of: noteOf },
        ...{ starts: range.starts, ends: range.ends },
      });
    },
  };
}
