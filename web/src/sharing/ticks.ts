/**
 * What was ticked as fine, or not fine any more, before it is published. Of each person and each
 * part, for as long as the page is open: the way to where something is fixed leads away and back.
 */

import { useState } from "react";
import type { Problem } from "./types";

type Ticks = ReadonlyMap<string, boolean>;
const none: Ticks = new Map();
const kept = new Map<string, Ticks>();

export const forgetTicks = () => {
  kept.clear();
};

/** `part` names the person and the part. */
export function useTicks(part: string) {
  const [ticks, setTicks] = useState(() => kept.get(part) ?? none);
  return {
    isFine: ({ key, fine }: Problem) => ticks.get(key) ?? fine,
    tick: ({ key }: Problem, isFine: boolean) => {
      const next = new Map(ticks).set(key, isFine);
      kept.set(part, next);
      setTicks(next);
    },
    /** Once it is published the server has them. */
    forget: () => {
      kept.delete(part);
    },
  };
}
