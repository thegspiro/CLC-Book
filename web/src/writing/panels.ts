import { useState } from "react";
import { recall, remember } from "../stored";

export type Side = "chapters" | "details";
type Shown = Record<Side, boolean>;

const NAME = "write.panels";

function read(userKey: string): Shown {
  const stored = recall(NAME, userKey);
  const is = (side: Side) =>
    !(typeof stored === "object" && stored !== null) ||
    (stored as Partial<Record<Side, unknown>>)[side] !== false;
  return { chapters: is("chapters"), details: is("details") };
}

/** Which of the two sides are shown, as chosen by this person on this device. */
export function usePanels(userKey: string) {
  const [shown, setShown] = useState(() => read(userKey));
  const show = (side: Side, on: boolean) => {
    const next = { ...shown, [side]: on };
    setShown(next);
    remember(NAME, userKey, next);
  };
  return [shown, show] as const;
}
