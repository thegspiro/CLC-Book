import { useEffect, useRef, useState } from "react";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { attachedServer } from "./server";
import type { Found } from "./types";

/** So long after the last key it is looked for. */
const WAIT_MS = 300;
/** As the server has it. */
export const LEAST = 2;
export const MOST = 200;

/**
 * Where these words are, in every text and transcript, or only in those of one source or in one
 * file. The last answer stays while the next one is on its way.
 */
export function useFoundIn(words: string, where: { source?: number; file?: number }) {
  const { user_key } = useMe();
  const { state, ended } = useSession();
  const [server] = useState(() => attachedServer(user_key));
  const [answer, setAnswer] = useState<{ found: Found; key: string } | null>(null);
  const [failed, setFailed] = useState<{ key: string; code: string } | null>(null);
  const [turn, setTurn] = useState(0);
  const isFirst = useRef(true);
  const { source, file } = where;
  const isLong = words.trim().length >= LEAST;
  const key = JSON.stringify([turn, source, file, words]);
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
      isFirst.current = false;
      try {
        const its = {
          ...(source === undefined ? {} : { source_id: source }),
          ...(file === undefined ? {} : { file_id: file }),
        };
        const found = await server.find(words, its, signal);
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
    // At once when the words were there from the first, and not at every key while someone types.
    const timer = setTimeout(() => void look(), isFirst.current ? 0 : WAIT_MS);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [isLong, isIn, server, words, source, file, key]);

  const error = isLong && failed?.key === key ? failed.code : null;
  return {
    isLong,
    found: isLong ? (answer?.found ?? null) : null,
    isCurrent: isLong && answer?.key === key && error === null,
    error,
    again: () => {
      isFirst.current = true;
      setTurn((now) => now + 1);
    },
  };
}
