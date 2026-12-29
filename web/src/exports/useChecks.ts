/** What to look at before a PDF is made, of just what is chosen. */

import { useEffect, useRef, useState } from "react";
import { apiFor } from "../api";
import { codeOf, isEnded, useMe, useSession } from "../session";
import type { Check, Scope } from "./types";

/** While boxes are ticked one after another, the whole book is not read for each. */
const CALM_MS = 300;

interface Found {
  key: string;
  checks: readonly Check[] | null;
  /** The code of what went wrong. */
  error: string | null;
}

/** `now` is anything that makes an earlier answer old. Nothing chosen is nothing to ask. */
export function useChecks(scope: Scope, now: string) {
  const { user_key } = useMe();
  const { ended } = useSession();
  const [found, setFound] = useState<Found | null>(null);
  const [round, setRound] = useState(0);
  const chosen = JSON.stringify(scope);
  const key = `${chosen} ${now} ${round}`;
  const onEnded = useRef(ended);
  useEffect(() => {
    onEnded.current = ended;
  });
  const isFirst = useRef(true);
  useEffect(() => {
    const wait = isFirst.current ? 0 : CALM_MS;
    isFirst.current = false;
    if (chosen === "[]") return;
    let isCurrent = true;
    const timer = setTimeout(() => {
      const body = { piece_ids: JSON.parse(chosen) as number[] | null };
      apiFor(user_key)
        .post<{ checks: Check[] }>("/exports/checks", body)
        .then(
          ({ checks }) => {
            if (isCurrent) setFound({ key, checks, error: null });
          },
          (cause: unknown) => {
            if (!isCurrent) return;
            const code = codeOf(cause);
            if (isEnded(code)) onEnded.current(code);
            else setFound({ key, checks: null, error: code });
          },
        );
    }, wait);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [chosen, key, user_key]);
  // A mark may have been taken away in another window.
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === "visible") setRound((before) => before + 1);
    };
    document.addEventListener("visibilitychange", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
    };
  }, []);
  return {
    /** Of what was chosen before, until the answer is there, so that the page does not jump. */
    checks: found?.checks ?? null,
    error: found?.error ?? null,
    isReading: found?.key !== key,
    again: () => {
      setRound(round + 1);
    },
  };
}
