/** The formatter that also makes the book, fetched only when a preview is first shown. */

import { useEffect, useState } from "react";
import type { Formatter } from "../../../citations/src/index.ts";
import type { ParseDate } from "./form";
import type { Edition } from "./types";

export type { Preview, Run } from "../../../citations/src/index.ts";

export interface Formatting {
  formatter: Formatter;
  parseDate: ParseDate;
}

/** One for each edition, kept while the page is open. */
const loaded = new Map<Edition, Promise<Formatting>>();

export function loadFormatting(edition: Edition): Promise<Formatting> {
  const before = loaded.get(edition);
  if (before !== undefined) return before;
  const loading = import("../../../citations/src/index.ts").then(
    async ({ loadFormatter, parseDate }) => ({
      formatter: await loadFormatter(edition),
      parseDate,
    }),
  );
  loaded.set(edition, loading);
  // The next time it is asked for, it is tried again.
  loading.catch(() => loaded.delete(edition));
  return loading;
}

/** Null while it loads. "failed" if it cannot be loaded, as with no connection. */
export function useFormatting(edition: Edition) {
  const [found, setFound] = useState<{ edition: Edition; is: Formatting | "failed" } | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let isWanted = true;
    const tell = (is: Formatting | "failed") => {
      if (isWanted) setFound({ edition, is });
    };
    loadFormatting(edition).then(tell, () => {
      tell("failed");
    });
    return () => {
      isWanted = false;
    };
  }, [edition, tries]);
  return {
    formatting: found?.edition === edition ? found.is : null,
    tryAgain: () => {
      setFound(null);
      setTries(tries + 1);
    },
  };
}
