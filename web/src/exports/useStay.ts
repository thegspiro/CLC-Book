/** Asks before a page is left with something on it that is not saved. */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { onBack } from "../leaving";
import { typedAhead } from "../writing/typedAhead";

/** The router numbers its pages, which tells how far away the browser has gone. */
const placeIn = (state: unknown) => {
  const idx =
    typeof state === "object" && state !== null ? (state as { idx?: unknown }).idx : undefined;
  return typeof idx === "number" ? idx : null;
};

/** `go` is what was asked for, for as long as the question is open. */
export function useStay(isDirty: boolean) {
  const navigate = useNavigate();
  const [go, setGo] = useState<(() => void) | null>(null);
  const dirty = useRef(isDirty);
  useLayoutEffect(() => {
    dirty.current = isDirty;
  }, [isDirty]);
  useEffect(() => {
    const here = placeIn(history.state);
    let isReturning = false;
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      if (!dirty.current || link === null) return;
      if (link.target !== "" || link.origin !== location.origin) return;
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
      event.preventDefault();
      event.stopPropagation();
      const { pathname, search, hash } = link;
      setGo(() => () => void navigate(pathname + search + hash));
    };
    // The browser's own buttons have gone already, so it is called back before the router hears of it.
    const onPop = (event: PopStateEvent) => {
      if (isReturning) {
        isReturning = false;
        event.stopImmediatePropagation();
        return;
      }
      const there = placeIn(event.state);
      if (!dirty.current || here === null || there === null || there === here) return;
      event.stopImmediatePropagation();
      isReturning = true;
      history.go(here - there);
      setGo(() => () => {
        dirty.current = false;
        history.go(there - here);
      });
    };
    const onClose = (event: BeforeUnloadEvent) => {
      if (dirty.current) event.preventDefault();
    };
    document.addEventListener("click", onClick, { capture: true });
    const stopHearing = onBack(onPop);
    window.addEventListener("beforeunload", onClose);
    return () => {
      document.removeEventListener("click", onClick, { capture: true });
      stopHearing();
      window.removeEventListener("beforeunload", onClose);
    };
  }, [navigate]);
  return {
    go,
    ask: (then: () => void) => {
      setGo(() => then);
    },
    stay: () => {
      setGo(null);
      // Letters typed on the way to a chapter have no way any more.
      typedAhead.cancel();
    },
    leave: () => {
      setGo(null);
      go?.();
    },
  };
}
