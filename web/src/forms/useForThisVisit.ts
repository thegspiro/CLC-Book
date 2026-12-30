import { useEffect, useRef } from "react";

/** What a list says was done is about this visit of it, so it is taken back when it closes. */
export function useForThisVisit(tell: (news: null) => void): void {
  const forget = useRef(tell);
  useEffect(() => {
    forget.current = tell;
  });
  const isGone = useRef(false);
  useEffect(() => {
    isGone.current = false;
    return () => {
      isGone.current = true;
      // StrictMode takes it away and back at once.
      queueMicrotask(() => {
        if (isGone.current) forget.current(null);
      });
    };
  }, []);
}
