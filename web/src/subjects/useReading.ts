/** What the server says of the whole book, and what changes while a page shows it. */

import { useEffect, useRef, useState } from "react";
import { codeOf, isEnded, useSession } from "../session";

/**
 * Read when the page opens, whenever the person is back at it, and when `about` is another one.
 * What was read before stays if it cannot be read again.
 */
export function useReading<T>(read: () => Promise<T>, about = "") {
  const { state, ended } = useSession();
  const [data, setData] = useState<T | null>(null);
  const [hasFailed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  // An answer to reading that is older than what is shown is dropped.
  const latest = useRef(0);
  const put = (now: T) => {
    latest.current += 1;
    setData(now);
    setFailed(false);
  };
  const again = async () => {
    const mine = (latest.current += 1);
    try {
      const now = await read();
      if (mine === latest.current) put(now);
    } catch (cause) {
      const code = codeOf(cause);
      if (isEnded(code)) ended(code);
      else if (mine === latest.current) setFailed(true);
    }
  };
  const now = useRef(again);
  useEffect(() => {
    now.current = again;
  });
  useEffect(() => {
    const look = () => {
      if (document.visibilityState !== "hidden") setRound((before) => before + 1);
    };
    document.addEventListener("visibilitychange", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
    };
  }, []);
  const isHere = state.status === "in" && state.expired === undefined;
  useEffect(() => {
    if (isHere) void now.current();
  }, [isHere, round, about]);
  return { data, hasFailed, again: () => void again(), put };
}
