import { useEffect, useRef, useState } from "react";
import { apiFor } from "../api";
import { codeOf, isEnded, useMe, useSession } from "../session";
import type { Found, Query } from "./types";

/** So long after the last key it is looked for. */
const WAIT_MS = 300;

/** The server takes no more letters than this. */
export const MOST_WORDS = 200;
export const MOST_NEW = 1_000;
/** One letter is nearly everywhere. */
export const LEAST_WORDS = 2;

interface Answer {
  found: Found;
  /** What was asked. */
  key: string;
}

/** What the book has of this, as it is saved. With `new`, also what each place would become. */
export function useFound(query: Query, words: string | null) {
  const { user_key } = useMe();
  const { state, ended } = useSession();
  const [own] = useState(() => apiFor(user_key));
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [failed, setFailed] = useState<{ key: string; code: string } | null>(null);
  const [turn, setTurn] = useState(0);
  const lastTurn = useRef<number>(undefined);
  const { match_case, whole_words } = query;
  const isLong = query.words.trim().length >= LEAST_WORDS;
  const body = JSON.stringify({
    ...{ words: query.words, match_case, whole_words },
    ...(words === null ? {} : { new: words }),
  });
  const key = `${turn} ${body}`;
  const onEnded = useRef(ended);
  useEffect(() => {
    onEnded.current = ended;
  });
  // After signing in again it is asked once more.
  const isIn = state.status === "in" && state.expired === undefined;
  useEffect(() => {
    if (!isLong || !isIn) return;
    const stop = new AbortController();
    const { signal } = stop;
    const look = async () => {
      try {
        const found = await own.post<Found>("/outline/find", JSON.parse(body) as object, {
          signal,
        });
        if (signal.aborted) return;
        setAnswer({ found, key });
        setFailed(null);
      } catch (error) {
        if (signal.aborted) return;
        const code = codeOf(error);
        if (isEnded(code)) onEnded.current(code);
        else setFailed({ key, code });
      }
    };
    // At once when it opens or is asked for, and not at every key while someone types.
    const isAsked = lastTurn.current !== turn;
    const timer = setTimeout(
      () => {
        lastTurn.current = turn;
        void look();
      },
      isAsked ? 0 : WAIT_MS,
    );
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [isLong, isIn, own, body, key, turn]);

  const code = isLong && failed?.key === key ? failed.code : null;
  return {
    /** The last answer stays while the next one is on its way. */
    found: isLong ? (answer?.found ?? null) : null,
    /** Whether it is the answer to what is asked now. */
    isCurrent: isLong && answer?.key === key && code === null,
    error: code,
    again: () => {
      setTurn((now) => now + 1);
    },
  };
}
