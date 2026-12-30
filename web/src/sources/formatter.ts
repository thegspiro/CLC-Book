/**
 * The way to ../citations, which also makes the book. The formatter itself is large, and is fetched
 * only when a preview is first shown.
 */

import { useEffect, useState } from "react";
import { loadFormatter, type Formatter } from "../../../citations/src/index.ts";
import type { Edition } from "./types";

export { dateWords, FIELDS_OF, parseDate } from "../../../citations/src/index.ts";
export type { Formatter, Preview, Run } from "../../../citations/src/index.ts";

/**
 * Null while it loads. "failed" if it cannot be loaded, as with no connection. Without an edition
 * it is not loaded.
 */
export function useFormatter(edition: Edition | null) {
  const [found, setFound] = useState<{ edition: Edition; is: Formatter | "failed" } | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (edition === null) return;
    let isWanted = true;
    const tell = (is: Formatter | "failed") => {
      if (isWanted) setFound({ edition, is });
    };
    loadFormatter(edition).then(tell, () => {
      tell("failed");
    });
    return () => {
      isWanted = false;
    };
  }, [edition, tries]);
  return {
    formatter: found?.edition === edition ? found.is : null,
    tryAgain: () => {
      setFound(null);
      setTries(tries + 1);
    },
  };
}
