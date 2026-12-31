/** The passages that were kept of the recordings of a source, and what can be done with them. */

import { useCallback, useEffect, useState } from "react";
import { codeOf, isEnded, useSession } from "../session";
import { newId } from "../writing/ids";
import { useAttached } from "./AttachedProvider";
import type { AttachedServer } from "./server";
import type { Passage, Range } from "./types";

export interface Passages {
  /** With those that were removed a moment ago, which can be put back. Null until they are read. */
  all: Passage[] | null;
  error: string | null;
  again: () => void;
  /** Puts one that the server has answered with in its place. */
  put: (passage: Passage) => void;
  server: AttachedServer | null;
  add: (file: number, range: Range, noteOf?: number | null) => Promise<Passage>;
}

/** With null, nothing is asked for. */
export function usePassages(source: number | null): Passages {
  const server = useAttached()?.server ?? null;
  const { ended } = useSession();
  const [all, setAll] = useState<Passage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (server === null || source === null) return;
    let isWanted = true;
    server.passages(source).then(
      (found) => {
        if (!isWanted) return;
        // One that was kept while they were read may not be among them.
        setAll((now) => [
          ...found,
          ...(now ?? []).filter(({ id }) => !found.some((one) => one.id === id)),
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
  const put = useCallback((passage: Passage) => {
    setAll((now) => [...(now ?? []).filter(({ id }) => id !== passage.id), passage]);
  }, []);
  return {
    ...{ all, error, put, server },
    again: () => {
      setTurn((now) => now + 1);
    },
    add: async (file, range, noteOf = null) => {
      if (server === null) throw new Error("nobody is told of the recordings");
      const made = await server.addPassage({
        ...{ key: newId(), file_id: file, note_of: noteOf },
        ...{ starts: range.starts, ends: range.ends },
      });
      put(made);
      return made;
    },
  };
}
