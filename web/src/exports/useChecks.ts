/** What to look at before a PDF is made, of just what is chosen. */

import { useEffect, useRef, useState } from "react";
import { apiFor } from "../api";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { askedFor, type Check, type Looked, type Names, type Only, type Scope } from "./types";

/** While boxes are ticked one after another, the whole book is not read for each. */
const CALM_MS = 300;

interface Found {
  key: string;
  checks: readonly Check[] | null;
  /** The code of what went wrong. */
  error: string | null;
  /** As the last answer had it. */
  hasIndex: boolean;
  hasNames: boolean;
  hasPhotos: boolean;
}

/** `now` is anything that makes an earlier answer old. Nothing chosen is nothing to ask. */
export function useChecks(scope: Scope, only: Only | null, names: Names, now: string) {
  const { user_key } = useMe();
  const { ended } = useSession();
  const [found, setFound] = useState<Found | null>(null);
  const [round, setRound] = useState(0);
  const isNothing = scope?.length === 0;
  const chosen = JSON.stringify(askedFor(scope, only, names));
  const key = `${chosen} ${now} ${round}`;
  const onEnded = useRef(ended);
  useEffect(() => {
    onEnded.current = ended;
  });
  const isFirst = useRef(true);
  useEffect(() => {
    const wait = isFirst.current ? 0 : CALM_MS;
    isFirst.current = false;
    if (isNothing) return;
    let isCurrent = true;
    const timer = setTimeout(() => {
      apiFor(user_key)
        .post<Looked>("/exports/checks", JSON.parse(chosen) as object)
        .then(
          ({ checks, has_index: hasIndex, has_photos: hasPhotos, published }) => {
            const hasNames = published > 0;
            if (isCurrent) setFound({ key, checks, error: null, hasIndex, hasNames, hasPhotos });
          },
          (cause: unknown) => {
            if (!isCurrent) return;
            const code = codeOf(cause);
            if (isEnded(code)) onEnded.current(code);
            else
              setFound((before) => ({
                ...{ key, checks: null, error: code, hasIndex: before?.hasIndex ?? false },
                hasNames: before?.hasNames ?? false,
                hasPhotos: before?.hasPhotos ?? false,
              }));
          },
        );
    }, wait);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [chosen, isNothing, key, user_key]);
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
    hasIndex: found?.hasIndex ?? false,
    /** Whether anybody has a published name. */
    hasNames: found?.hasNames ?? false,
    hasPhotos: found?.hasPhotos ?? false,
    isReading: found?.key !== key,
    again: () => {
      setRound(round + 1);
    },
  };
}
