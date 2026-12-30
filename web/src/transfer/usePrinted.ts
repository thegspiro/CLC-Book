/**
 * How sources and footnotes will print. Each takes the formatter a moment, so only what is on the
 * page is made, one after another, with room between them for the page to answer.
 */

import { useEffect, useState } from "react";
import type { Formatter } from "../sources/formatter";

export interface Job<T> {
  /** All that it depends on. */
  key: string;
  make: (formatter: Formatter) => T;
}

/** What was made before, also on another step. */
const made = new WeakMap<Formatter, Map<string, unknown>>();

const FAILED = Symbol("failed");
const isFailed = (one: unknown) => one === FAILED;

export function usePrinted<T>(
  formatter: Formatter | "failed" | null,
  jobs: readonly Job<T>[],
): (key: string) => T | "failed" | null {
  const [, setCount] = useState(0);
  const known = formatter === null || formatter === "failed" ? undefined : made.get(formatter);
  const next = jobs.find(({ key }) => known?.has(key) !== true);
  useEffect(() => {
    if (formatter === null || formatter === "failed" || next === undefined) return;
    const timer = setTimeout(() => {
      const all = made.get(formatter) ?? new Map<string, unknown>();
      made.set(formatter, all);
      try {
        all.set(next.key, next.make(formatter));
      } catch (error) {
        console.error(error);
        all.set(next.key, FAILED);
      }
      setCount((before) => before + 1);
    });
    return () => {
      clearTimeout(timer);
    };
  });
  return (key) => {
    if (formatter === "failed") return "failed";
    const one = known?.get(key);
    if (one === undefined) return null;
    return isFailed(one) ? "failed" : (one as T);
  };
}
