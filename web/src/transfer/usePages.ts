/**
 * A long list, some at a time. What is answered stays where it is, so that nothing moves, until
 * the next ones are asked for. Those come from what is left by then.
 */

import { useState } from "react";

export const AT_ONCE = 20;

/** `all` in its order. For another list or another `isWanted`, give the component another key. */
export function usePages(all: readonly string[], isWanted: (id: string) => boolean) {
  const [pages, setPages] = useState<readonly (readonly string[])[]>(() => [
    all.filter(isWanted).slice(0, AT_ONCE),
  ]);
  const shown = pages.at(-1) ?? [];
  const here = new Set(shown);
  const last = all.indexOf(shown.at(-1) ?? "");
  const after = all.slice(last + 1).filter(isWanted);
  /** Those that were passed over before. */
  const passed = all.slice(0, last + 1).filter((id) => isWanted(id) && !here.has(id));
  const next = (after.length > 0 ? after : passed).slice(0, AT_ONCE);
  return {
    shown,
    /** How many come next, and whether they are from the beginning again. */
    more: next.length,
    isRound: after.length === 0 && next.length > 0,
    /** All that are wanted and are not on this page. */
    others: after.length + passed.length,
    hasEarlier: pages.length > 1,
    next: () => {
      setPages((now) => [...now, next]);
    },
    earlier: () => {
      setPages((now) => (now.length > 1 ? now.slice(0, -1) : now));
    },
  };
}
