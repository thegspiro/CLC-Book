import { useEffect, useRef } from "react";

/**
 * Runs once when first shown, or later, when it is wanted. StrictMode runs effects twice, which
 * must not send twice.
 */
export function useOnce(work: () => unknown, isWanted = true): void {
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !isWanted) return;
    done.current = true;
    work();
  });
}
