import { useEffect, useRef } from "react";

/** Runs once when first shown. StrictMode runs effects twice, which must not send twice. */
export function useOnce(work: () => unknown): void {
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    work();
  });
}
